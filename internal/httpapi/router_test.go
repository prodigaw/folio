package httpapi

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSafeResolveUnderDirHandlesLeadingSlashCrossPlatform(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "robots.txt"), []byte("User-agent: *\nDisallow: /\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log('ok');"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644); err != nil {
		t.Fatal(err)
	}

	if got, ok := safeResolveUnderDir(dir, "/robots.txt"); !ok || filepath.Base(got) != "robots.txt" {
		t.Fatalf("expected /robots.txt to resolve, got ok=%v path=%q", ok, got)
	}
	if got, ok := safeResolveUnderDir(dir, "robots.txt"); !ok || filepath.Base(got) != "robots.txt" {
		t.Fatalf("expected robots.txt to resolve, got ok=%v path=%q", ok, got)
	}
	if got, ok := safeResolveUnderDir(dir, "/assets/app.js"); !ok || filepath.Base(got) != "app.js" {
		t.Fatalf("expected /assets/app.js to resolve, got ok=%v path=%q", ok, got)
	}
	if _, ok := safeResolveUnderDir(dir, "/assets/missing.js"); ok {
		t.Fatalf("expected missing file to fail resolution")
	}
	if _, ok := safeResolveUnderDir(dir, "/.env"); ok {
		t.Fatalf("expected hidden dotfile to be rejected")
	}
	if _, ok := safeResolveUnderDir(dir, `/..\secret.txt`); ok {
		t.Fatalf("expected backslash traversal to be rejected")
	}
	if _, ok := safeResolveUnderDir(dir, "/C:/Windows/win.ini"); ok {
		t.Fatalf("expected drive-letter path to be rejected")
	}
}
