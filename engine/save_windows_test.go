//go:build windows

package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"runtime"
	"syscall"
	"testing"
)

func TestSaveLockLifetime(t *testing.T) {
	if path := os.Getenv("MDE_TEST_LOCK_PATH"); path != "" {
		lock, err := lockSave(path)
		if err != nil {
			t.Fatal(err)
		}
		os.Stdout.Write([]byte{1})
		io.Copy(io.Discard, os.Stdin)
		runtime.KeepAlive(lock)
		os.Exit(0) // Simulate exiting without a deferred Close.
	}
	d, path := fixture(t, "original")
	if err := d.edit(8, 8, "!"); err != nil {
		t.Fatal(err)
	}
	child := exec.Command(os.Args[0], "-test.run=^TestSaveLockLifetime$")
	child.Env = append(os.Environ(), "MDE_TEST_LOCK_PATH="+path)
	writer, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	reader, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if child.ProcessState == nil {
			child.Process.Kill()
			child.Wait()
		}
	}()
	var ready [1]byte
	if _, err := io.ReadFull(reader, ready[:]); err != nil || ready[0] != 1 {
		t.Fatalf("helper did not acquire lock: %v", err)
	}
	if err := d.save(""); !errors.Is(err, errSaveBusy) || !d.dirty || contents(t, d) != "original!" {
		t.Fatalf("second process ignored lock or lost its edits: %v", err)
	}
	writer.Close()
	if err = child.Wait(); err != nil {
		t.Fatal(err)
	}
	if err = d.save(""); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(saveLockPath(path)); !os.IsNotExist(err) {
		t.Fatalf("unexpected lock after process exit: %v", err)
	}
}

func TestExistingSaveMarkerIsHarmless(t *testing.T) {
	d, path := fixture(t, "original")
	marker := saveLockPath(path)
	if err := os.WriteFile(marker, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := d.edit(8, 8, "!"); err != nil {
		t.Fatal(err)
	}
	if err := d.save(""); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(marker); err != nil || string(got) != "keep" {
		t.Fatalf("modified an unrelated file: %q %v", got, err)
	}
}

func TestBlockedRenamePreservesBothVersionsAndUnlocks(t *testing.T) {
	d, path := fixture(t, "original")
	if err := d.edit(8, 8, "!"); err != nil {
		t.Fatal(err)
	}
	// Deny share-delete locally to exercise both Windows rename paths.
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := syscall.CreateFile(name, syscall.GENERIC_READ, syscall.FILE_SHARE_READ,
		nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	err = d.save("")
	syscall.CloseHandle(h)
	if err == nil || d.privateSnapshot == "" || !d.dirty || contents(t, d) != "original!" {
		t.Fatalf("expected recoverable failure after legacy retry: %v", err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "original" {
		t.Fatalf("damaged original: %q %v", got, err)
	}
	if err = d.save(""); err != nil {
		t.Fatal(err)
	}
}
