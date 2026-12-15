package security

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/pbkdf2"
)

const (
	argonTime    = 3
	argonMemory  = 64 * 1024 // 64 MiB
	argonThreads = 2
	argonKeyLen  = 32
	saltLen      = 16
)

// Precomputed dummy Argon2id hash (matching argonTime=3, argonMemory=64MiB, argonThreads=2)
// executed when username does not match, eliminating the username enumeration timing side-channel
// without paying a 64 MiB Argon2id startup cost on every binary launch or test run.
const dummyHash = "$argon2id$v=19$m=65536,t=3,p=2$Zm9saW9kdW1teXNhbHQwMQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

// argonSem caps concurrent 64 MiB Argon2id evaluations so burst login floods cannot OOM a 512M host.
var argonSem = make(chan struct{}, 3)

// HashPassword generates a fresh Argon2id PHC string hash.
func HashPassword(password string) (string, error) {
	salt := make([]byte, saltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}
	dk := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf(
		"$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version,
		argonMemory,
		argonTime,
		argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(dk),
	), nil
}

// VerifyCredentials validates username (case-insensitive, trimmed, constant-time) and password
// against Argon2id, PBKDF2-HMAC-SHA256, or legacy SHA-256 hashes, ALWAYS running the KDF
// even when username does not match to prevent timing-based username enumeration.
func VerifyCredentials(expectedUser, expectedHash, inputUser, inputPassword string) bool {
	expU := strings.ToLower(strings.TrimSpace(expectedUser))
	inU := strings.ToLower(strings.TrimSpace(inputUser))
	userOK := expU != "" && subtle.ConstantTimeCompare([]byte(expU), []byte(inU)) == 1

	hashToCheck := strings.TrimSpace(expectedHash)
	hasStoredHash := hashToCheck != ""
	if (!userOK || !hasStoredHash) && hashToCheck == "" && dummyHash != "" {
		// Run dummy hash when stored hash is empty so response latency stays constant
		hashToCheck = dummyHash
	}
	passOK := VerifyPassword(hashToCheck, inputPassword)
	return userOK && hasStoredHash && passOK
}

// VerifyPassword verifies a plaintext password against:
// 1. $argon2id$... (new primary format)
// 2. pbkdf2_sha256$<iterations>$<salt_hex>$<dk_hex> (legacy migrated format)
// 3. 64-char hex sha256("schwab-sync:" + password) (earliest legacy compatibility)
func VerifyPassword(storedHash, password string) bool {
	h := strings.TrimSpace(storedHash)
	if h == "" || password == "" {
		return false
	}
	if strings.HasPrefix(h, "$argon2id$") {
		return verifyArgon2id(h, password)
	}
	if strings.HasPrefix(h, "pbkdf2_sha256$") {
		return verifyPBKDF2(h, password)
	}
	if len(h) == 64 && isHex(h) {
		return verifyLegacySHA256(h, password)
	}
	return false
}

func verifyArgon2id(encoded, password string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var ver int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &ver); err != nil || ver != argon2.Version {
		return false
	}
	var mem, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &mem, &t, &p); err != nil {
		return false
	}
	// Bound Argon2id cost parameters so corrupted hashes cannot OOM or CPU-starve the server.
	if mem < 8*1024 || mem > 512*1024 || t == 0 || t > 16 || p == 0 || p > 16 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 || len(salt) > 64 {
		return false
	}
	expectedDK, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expectedDK) < 16 || len(expectedDK) > 64 {
		return false
	}
	argonSem <- struct{}{}
	defer func() { <-argonSem }()
	dk := argon2.IDKey([]byte(password), salt, t, mem, p, uint32(len(expectedDK)))
	return subtle.ConstantTimeCompare(dk, expectedDK) == 1
}

func verifyPBKDF2(encoded, password string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 {
		return false
	}
	iters, err := strconv.Atoi(parts[1])
	if err != nil || iters < 1000 || iters > 5_000_000 {
		return false
	}
	salt, err := hex.DecodeString(parts[2])
	if err != nil {
		return false
	}
	expectedDK, err := hex.DecodeString(parts[3])
	if err != nil || len(expectedDK) == 0 {
		return false
	}
	dk := pbkdf2.Key([]byte(password), salt, iters, len(expectedDK), sha256.New)
	return subtle.ConstantTimeCompare(dk, expectedDK) == 1
}

func verifyLegacySHA256(expectedHex, password string) bool {
	sum := sha256.Sum256([]byte("schwab-sync:" + password))
	got := hex.EncodeToString(sum[:])
	return hmac.Equal([]byte(strings.ToLower(expectedHex)), []byte(got))
}

func isHex(s string) bool {
	_, err := hex.DecodeString(s)
	return err == nil
}

// RandomTokenHex returns n cryptographically random bytes encoded as lowercase hex.
func RandomTokenHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// HashToken hashes a raw session token with SHA-256 for safe DB storage.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
