package main

import (
	"errors"
	"os"
)

// The desktop captures this before asking for overwrite confirmation.
// FileTime is a count of 100 ns intervals since 1601-01-01 UTC.
type targetVersion struct {
	Exists     bool
	Size       int64
	WriteTicks int64
}

func (v *targetVersion) matches(info os.FileInfo) bool {
	if v == nil {
		return true
	}
	if info == nil {
		return !v.Exists
	}
	t := info.ModTime()
	ticks := (t.Unix()+11644473600)*10000000 + int64(t.Nanosecond()/100)
	return v.Exists && v.Size == info.Size() && v.WriteTicks == ticks
}

type saveTarget struct {
	path     string
	info     os.FileInfo // nil only when a new file is required
	original bool
}

var errTargetChanged = errors.New("目标文件已被移动或被其他程序修改，请另存为以保留编辑内容")
var errSaveBusy = errors.New("无法锁定目标文件，其他窗口可能正在保存，请稍后重试或另存为")

// On Windows os.Stat may defer looking up the file ID until os.SameFile.
// Capture it from an open handle now, before writing the temporary file.
func targetInfo(path string) (os.FileInfo, error) {
	f, err := openSnapshot(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return f.Stat()
}

func (d *document) prepareTarget(path string, expected *targetVersion) (saveTarget, error) {
	target := saveTarget{path: path, original: d.original != nil && samePath(path, d.path)}
	if target.original {
		target.info = d.opened
		return target, target.verify()
	}
	info, err := targetInfo(path)
	if err != nil {
		return target, err
	}
	if !expected.matches(info) || info != nil && !info.Mode().IsRegular() {
		return target, errTargetChanged
	}
	target.info = info
	return target, nil
}

func (t saveTarget) verify() error {
	info, err := targetInfo(t.path)
	if err != nil || info == nil || !os.SameFile(t.info, info) ||
		info.Size() != t.info.Size() || !info.ModTime().Equal(t.info.ModTime()) {
		return errTargetChanged
	}
	return nil
}

func (t saveTarget) commit(temp string, d *document) error {
	if t.info == nil {
		// A separate existence check followed by a replacing rename would
		// overwrite a file created while we were writing the document.
		err := installNew(temp, t.path)
		if os.IsExist(err) {
			return errTargetChanged
		}
		return err
	}
	// Serialize the final comparison and every rename attempt. A second
	// editor either sees the winning version or fails to obtain the lock.
	lock, err := lockSave(t.path)
	if err != nil {
		return errSaveBusy
	}
	defer lock.Close()
	if err = t.verify(); err != nil {
		return err
	}
	err = replaceFile(temp, t.path, t.verify)
	if err == nil || !t.original || !retryWithoutReader(err) {
		return err
	}
	if err = d.detachSnapshot(); err != nil {
		return err
	}
	if err = t.verify(); err != nil {
		return err
	}
	return os.Rename(temp, t.path)
}
