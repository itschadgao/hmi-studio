"""Wall-clock pulses for the isolated desktop simulation worker. No device access."""
import sys
import time


def run(period_ms: int) -> None:
    if period_ms not in (10, 20, 50, 100):
        raise ValueError('invalid clock period')
    # Do not change system timer resolution or spin on a core. Only the tick index crosses stdout.
    period = period_ms * 1_000_000
    origin = time.perf_counter_ns()
    index = 0
    while True:
        remaining = origin + index * period - time.perf_counter_ns()
        if remaining > 0:
            time.sleep(remaining / 1_000_000_000)
        index = max(index, (time.perf_counter_ns() - origin) // period)
        sys.stdout.buffer.write(index.to_bytes(8, 'little'))
        sys.stdout.buffer.flush()
        index += 1


if __name__ == '__main__':
    try:
        run(int(sys.argv[1]))
    except (BrokenPipeError, OSError):
        # Closing the worker releases its private pipe.
        pass
