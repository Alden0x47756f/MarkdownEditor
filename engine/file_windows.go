//go:build windows

package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var setFileInformation = syscall.NewLazyDLL("kernel32.dll").NewProc("SetFileInformationByHandle")

// Keeping this handle open pins the original bytes even if another editor
// replaces the name. Windows rename needs every reader to allow share-delete.
func openSnapshot(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	h, err := syscall.CreateFile(name, syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_DELETE, nil,
		syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(h), path), nil
}

func retryWithoutReader(err error) bool {
	return errors.Is(err, syscall.ERROR_ACCESS_DENIED) || errors.Is(err, syscall.Errno(32)) || errors.Is(err, syscall.Errno(87)) || errors.Is(err, syscall.Errno(50))
}

// A share-denying handle in the destination directory also coordinates
// clients using a mapped drive or a UNC path to the same SMB directory.
// Keep the name short, case independent, and free of the document name.
func saveLockPath(path string) string {
	key := sha256.Sum256([]byte(strings.ToUpper(filepath.Base(path))))
	return filepath.Join(filepath.Dir(path), fmt.Sprintf(".mde-%x.lck", key[:8]))
}

func lockSave(path string) (*os.File, error) {
	name := saveLockPath(path)
	p, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	const deleteOnClose = 0x04000000
	h, err := syscall.CreateFile(p, syscall.GENERIC_READ|syscall.GENERIC_WRITE, 0, nil,
		syscall.CREATE_NEW, syscall.FILE_ATTRIBUTE_HIDDEN|deleteOnClose, 0)
	if os.IsExist(err) || err == syscall.Errno(87) || err == syscall.Errno(50) {
		// A stale marker or a server without delete-on-close support is
		// harmless. Only the live, exclusive handle grants ownership.
		// Never truncate or delete an existing file at this name.
		mode := uint32(syscall.OPEN_EXISTING)
		if !os.IsExist(err) {
			mode = syscall.OPEN_ALWAYS
		}
		h, err = syscall.CreateFile(p, syscall.GENERIC_READ, 0, nil,
			mode, syscall.FILE_ATTRIBUTE_HIDDEN|syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	}
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}

func installNew(source, target string) error {
	from, err := syscall.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return syscall.MoveFile(from, to)
}

// FileRenameInfoEx permits an atomic replacement while our read-only handle
// to the old content is still open. Legacy MoveFileEx refuses that operation.
func replaceFile(source, target string, recheck func() error) error {
	from, err := syscall.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := syscall.UTF16FromString(target)
	if err != nil {
		return err
	}
	const deleteAccess = 0x10000
	h, err := syscall.CreateFile(from, deleteAccess,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return &os.PathError{Op: "rename", Path: source, Err: err}
	}
	defer syscall.CloseHandle(h)
	type renameInfo struct {
		flags  uint32
		root   uintptr
		length uint32
		name   [1]uint16
	}
	const fileRenameInfoEx = 22
	const replaceExistingWithOpenHandles = 0x1 | 0x2
	nameOffset := unsafe.Offsetof(renameInfo{}.name)
	size := nameOffset + uintptr(len(to))*2
	buffer := make([]byte, size)
	header := (*renameInfo)(unsafe.Pointer(&buffer[0]))
	header.flags = replaceExistingWithOpenHandles
	header.length = uint32((len(to) - 1) * 2)
	copy(unsafe.Slice(&header.name[0], len(to)), to)
	ret, _, callErr := setFileInformation.Call(uintptr(h), fileRenameInfoEx, uintptr(unsafe.Pointer(header)), size)
	if ret == 0 {
		// Some remote file systems accept only legacy renames. Recheck
		// first in case the failed call changed the destination.
		if err := recheck(); err != nil {
			return err
		}
		if err := os.Rename(source, target); err != nil {
			return fmt.Errorf("无法替换文件（扩展重命名：%v）：%w", callErr, err)
		}
		return nil
	}
	return nil
}
