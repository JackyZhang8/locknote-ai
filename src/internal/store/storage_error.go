package store

import (
	"errors"
	"os"
	"syscall"

	sqlite3 "modernc.org/sqlite/lib"
)

var ErrResourceLimit = errors.New("超出资源限制")

type StorageProblem struct {
	Code    string `json:"code"`
	Message string `json:"error"`
}

func ClassifyStorageError(err error) *StorageProblem {
	var coded interface{ Code() int }
	var code int
	if errors.As(err, &coded) {
		code = coded.Code() & 255
	}
	switch {
	case errors.Is(err, ErrResourceLimit):
		return &StorageProblem{"RESOURCE_LIMIT", err.Error()}
	case code == sqlite3.SQLITE_FULL || errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT):
		return &StorageProblem{"DISK_FULL", "磁盘空间不足，请释放空间后重试。"}
	case code == sqlite3.SQLITE_READONLY || errors.Is(err, syscall.EROFS) || errors.Is(err, os.ErrPermission):
		return &StorageProblem{"READ_ONLY", "存储位置只读或没有写入权限。"}
	case code == sqlite3.SQLITE_BUSY || code == sqlite3.SQLITE_LOCKED:
		return &StorageProblem{"DATABASE_BUSY", "数据库正忙，请稍后重试。"}
	case code == sqlite3.SQLITE_CORRUPT || code == sqlite3.SQLITE_NOTADB:
		return &StorageProblem{"DATABASE_CORRUPT", "数据库可能损坏，请保留原文件并检查备份。"}
	case code == sqlite3.SQLITE_IOERR || code == sqlite3.SQLITE_CANTOPEN || errors.Is(err, syscall.EIO) || errors.Is(err, os.ErrNotExist):
		return &StorageProblem{"STORAGE_UNAVAILABLE", "存储不可用，请检查磁盘连接和数据目录。"}
	}
	return nil
}
