//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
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

// FileRenameInfoEx permits an atomic replacement while our read-only handle
// to the old content is still open. Legacy MoveFileEx refuses that operation.
func replaceFile(source, target string) error {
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
		// Some remote file systems accept only legacy renames. Such a rename
		// can still succeed when saving to a fresh destination.
		if err := os.Rename(source, target); err != nil {
			return fmt.Errorf("无法替换文件（扩展重命名：%v）：%w", callErr, err)
		}
		return nil
	}
	return nil
}
