//go:build !windows

package main

import (
	"os"
	"syscall"
)

func openSnapshot(path string) (*os.File, error) { return os.Open(path) }

func retryWithoutReader(error) bool { return false }

func lockSave(path string) (*os.File, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// The caller removes the temporary name after installation.
func installNew(source, target string) error { return os.Link(source, target) }

func replaceFile(source, target string, _ func() error) error { return os.Rename(source, target) }
