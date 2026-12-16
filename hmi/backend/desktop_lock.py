"""Hold one process lock per HMI data directory for the backend lifetime."""
import os
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def lock_data_directory(data_dir):
    root = Path(data_dir)
    root.mkdir(parents=True, exist_ok=True)
    with (root / ".backend.lock").open("a+b", buffering=0) as guard:
        guard.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(guard.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("此 HMI 数据目录已由另一实例打开，请先关闭旧窗口。") from error
        yield
