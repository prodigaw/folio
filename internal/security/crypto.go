package security

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// KeyRing encrypts and decrypts sensitive blobs (such as Schwab OAuth tokens) at rest
// using AES-256-GCM with a dedicated 32-byte key stored with 0600 permissions.
type KeyRing struct {
	key []byte
}

// LoadOrCreateKeyRing loads or atomically creates a 32-byte master key file under dataDir.
func LoadOrCreateKeyRing(dataDir string) (*KeyRing, error) {
	if envKey := strings.TrimSpace(os.Getenv("FOLIO_MASTER_KEY")); envKey != "" {
		raw, err := hex.DecodeString(envKey)
		if err != nil || len(raw) != 32 {
			return nil, fmt.Errorf("FOLIO_MASTER_KEY must be 64 hex chars (32 bytes)")
		}
		return &KeyRing{key: raw}, nil
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("mkdir data dir: %w", err)
	}
	keyPath := filepath.Join(dataDir, "master.key")
	if b, err := os.ReadFile(keyPath); err == nil {
		raw, decErr := hex.DecodeString(strings.TrimSpace(string(b)))
		if decErr == nil && len(raw) == 32 {
			return &KeyRing{key: raw}, nil
		}
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return nil, fmt.Errorf("generate master key: %w", err)
	}
	tmpPath := keyPath + ".tmp"
	if err := os.WriteFile(tmpPath, []byte(hex.EncodeToString(raw)+"\n"), 0o600); err != nil {
		return nil, fmt.Errorf("write master key: %w", err)
	}
	if err := os.Rename(tmpPath, keyPath); err != nil {
		_ = os.Remove(tmpPath)
		return nil, fmt.Errorf("commit master key: %w", err)
	}
	return &KeyRing{key: raw}, nil
}

// NewEphemeralKeyRing creates an in-memory key ring for unit tests.
func NewEphemeralKeyRing() *KeyRing {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	return &KeyRing{key: raw}
}

func (k *KeyRing) Encrypt(plaintext []byte) ([]byte, error) {
	block, err := aes.NewCipher(k.key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plaintext, nil), nil
}

func (k *KeyRing) Decrypt(ciphertext []byte) ([]byte, error) {
	block, err := aes.NewCipher(k.key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	ns := gcm.NonceSize()
	if len(ciphertext) < ns {
		return nil, fmt.Errorf("ciphertext too short")
	}
	nonce, body := ciphertext[:ns], ciphertext[ns:]
	return gcm.Open(nil, nonce, body, nil)
}
