//go:build !windows

package main

import "os"

func openSnapshot(path string) (*os.File, error) { return os.Open(path) }

func retryWithoutReader(error) bool { return false }

func replaceFile(source, target string) error { return os.Rename(source, target) }
