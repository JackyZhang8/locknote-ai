package store

import (
	"context"
	"fmt"
	"os"
	"time"
)

func libraryLock(path string, shared, wait bool) (*os.File, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		locked, err := tryLock(file, shared)
		if locked {
			return file, nil
		}
		if err != nil || !wait || time.Now().After(deadline) {
			file.Close()
			if err != nil {
				return nil, err
			}
			return nil, fmt.Errorf("笔记库正在使用，请稍后重试或关闭其他实例：%s", path)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (s *Store) DataVersion() (int64, error) {
	return s.DataVersionContext(context.Background())
}

func (s *Store) DataVersionContext(ctx context.Context) (int64, error) {
	var version int64
	err := s.db.QueryRowContext(ctx, "PRAGMA data_version").Scan(&version)
	return version, err
}
