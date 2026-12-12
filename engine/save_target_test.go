package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestConcurrentSaveKeepsLosingEdits(t *testing.T) {
	for i := 0; i < 20; i++ {
		a, path := fixture(t, "0")
		b, err := openDocument(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(b.close)
		if err = a.edit(0, 1, "A"); err != nil {
			t.Fatal(err)
		}
		if err = b.edit(0, 1, "B"); err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		first, second := make(chan error, 1), make(chan error, 1)
		go func() { <-start; first <- a.save("") }()
		go func() { <-start; second <- b.save("") }()
		close(start)
		one, two := <-first, <-second
		if (one == nil) == (two == nil) || a.dirty != (one != nil) || b.dirty != (two != nil) {
			t.Fatalf("expected one clean winner, got %v and %v", one, two)
		}
		winner := "A"
		if two == nil {
			winner = "B"
		}
		got, err := os.ReadFile(path)
		if err != nil || string(got) != winner || contents(t, a) != "A" || contents(t, b) != "B" {
			t.Fatalf("lost an edit: %q %v", got, err)
		}
	}
}

func TestSaveAsRechecksDestination(t *testing.T) {
	for _, existing := range []bool{false, true} {
		d, path := fixture(t, "A")
		dest := filepath.Join(filepath.Dir(path), "copy.md")
		if existing {
			if err := os.WriteFile(dest, []byte("B"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		target, err := d.prepareTarget(dest, nil)
		if err != nil {
			t.Fatal(err)
		}
		// A third party creates or replaces the target after save starts.
		// Even equal length and timestamp must not disguise a new file ID.
		other := dest + ".new"
		if err = os.WriteFile(other, []byte("C"), 0600); err != nil {
			t.Fatal(err)
		}
		if existing {
			m := target.info.ModTime()
			if err = os.Chtimes(other, m, m); err != nil {
				t.Fatal(err)
			}
		}
		if err = os.Rename(other, dest); err != nil {
			t.Fatal(err)
		}
		tmp := dest + ".tmp"
		if err = os.WriteFile(tmp, []byte("A"), 0600); err != nil {
			t.Fatal(err)
		}
		if err = target.commit(tmp, d); !errors.Is(err, errTargetChanged) {
			t.Fatalf("expected conflict, got %v", err)
		}
		if got, err := os.ReadFile(dest); err != nil || string(got) != "C" {
			t.Fatalf("overwrote a concurrent save: %q %v", got, err)
		}
	}
}

func TestSaveAsChecksDialogVersion(t *testing.T) {
	d, path := fixture(t, "A")
	if err := d.edit(1, 1, "!"); err != nil {
		t.Fatal(err)
	}
	dest := path + ".copy"
	if err := os.WriteFile(dest, []byte("B"), 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(dest)
	if err != nil {
		t.Fatal(err)
	}
	ticks := info.ModTime().UnixNano()/100 + 116444736000000000
	for _, v := range []targetVersion{{}, {true, 2, ticks}, {true, 1, ticks - 1}} {
		_, err = handle(&d, request{Op: "save", Path: dest, ExpectedTarget: &v})
		if !errors.Is(err, errTargetChanged) || !d.dirty || contents(t, d) != "A!" {
			t.Fatalf("stale confirmation accepted or local edit lost: %v", err)
		}
	}
	v := targetVersion{true, 1, ticks}
	if _, err = handle(&d, request{Op: "save", Path: dest, ExpectedTarget: &v}); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(dest); err != nil || string(got) != "A!" || d.dirty {
		t.Fatalf("valid overwrite failed: %q %v", got, err)
	}
}
