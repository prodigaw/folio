package security

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// KeyRing encrypts and decrypts sensitive blobs (such as Schwab OAuth tokens) at rest
// using AES-256-GCM with a dedicated 32-byte key stored with 0600 permissions.
// The cipher.AEAD instance is precomputed once and reused safely across goroutines.
type KeyRing struct {
	key []byte
	gcm cipher.AEAD
}

func newKeyRing(raw []byte) (*KeyRing, error) {
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &KeyRing{key: raw, gcm: gcm}, nil
}

// LoadOrCreateKeyRing loads or atomically creates a 32-byte master key file under dataDir.
func LoadOrCreateKeyRing(dataDir string) (*KeyRing, error) {
	if envKey := strings.TrimSpace(os.Getenv("FOLIO_MASTER_KEY")); envKey != "" {
		raw, err := hex.DecodeString(envKey)
		if err != nil || len(raw) != 32 {
			return nil, fmt.Errorf("FOLIO_MASTER_KEY must be 64 hex chars (32 bytes)")
		}
		return newKeyRing(raw)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("mkdir data dir: %w", err)
	}
	keyPath := filepath.Join(dataDir, "master.key")
	readKey := func() (*KeyRing, error) {
		b, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, err
		}
		raw, decErr := hex.DecodeString(strings.TrimSpace(string(b)))
		if decErr != nil || len(raw) != 32 {
			return nil, fmt.Errorf("invalid master key in %s: refusing to overwrite existing key", keyPath)
		}
		_ = os.Chmod(keyPath, 0o600)
		return newKeyRing(raw)
	}

	if kr, err := readKey(); err == nil {
		return kr, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("load master key: %w", err)
	}

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return nil, fmt.Errorf("generate master key: %w", err)
	}
	f, err := os.OpenFile(keyPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return readKey()
		}
		return nil, fmt.Errorf("create master key: %w", err)
	}
	if _, err := f.Write([]byte(hex.EncodeToString(raw) + "\n")); err != nil {
		_ = f.Close()
		_ = os.Remove(keyPath)
		return nil, fmt.Errorf("write master key: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("sync master key: %w", err)
	}
	if err := f.Close(); err != nil {
		return nil, fmt.Errorf("close master key: %w", err)
	}
	return newKeyRing(raw)
}

// NewEphemeralKeyRing creates an in-memory key ring for unit tests.
func NewEphemeralKeyRing() *KeyRing {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic(fmt.Sprintf("rand.Read failed: %v", err))
	}
	kr, err := newKeyRing(raw)
	if err != nil {
		panic(fmt.Sprintf("newKeyRing failed: %v", err))
	}
	return kr
}

func (k *KeyRing) aead() (cipher.AEAD, error) {
	if k.gcm != nil {
		return k.gcm, nil
	}
	block, err := aes.NewCipher(k.key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (k *KeyRing) Encrypt(plaintext []byte) ([]byte, error) {
	gcm, err := k.aead()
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
	gcm, err := k.aead()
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
