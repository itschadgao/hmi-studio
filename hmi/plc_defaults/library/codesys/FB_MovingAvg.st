// 滑动平均滤波
FUNCTION_BLOCK FB_MovingAvg
// 滑动平均滤波（窗口 1~32 个采样）
// - 每次调用采样一次；缓冲区未满时按已有样本数求平均
// - 每周期重新求和，不存在浮点累计误差
// - 修改 WindowSize 或 Reset 会清空缓冲区
VAR_INPUT
    Value           : REAL;                  // 输入值
    WindowSize      : INT := 10;             // 窗口长度 1~32
    Reset           : BOOL;                  // 清空缓冲区
END_VAR
VAR_OUTPUT
    Out             : REAL;                  // 平均值
    Full            : BOOL;                  // 缓冲区已填满
END_VAR
VAR
    buf             : ARRAY[0..31] OF REAL;
    idx             : INT;
    count           : INT;
    lastWin         : INT;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
    sum             : REAL;
END_VAR

n := WindowSize;
IF n < 1 THEN
    n := 1;
ELSIF n > 32 THEN
    n := 32;
END_IF;

IF Reset OR (n <> lastWin) THEN
    idx := 0;
    count := 0;
    lastWin := n;
END_IF;

buf[idx] := Value;
idx := idx + 1;
IF idx >= n THEN
    idx := 0;
END_IF;
IF count < n THEN
    count := count + 1;
END_IF;

sum := 0.0;
FOR i := 0 TO count - 1 DO
    sum := sum + buf[i];
END_FOR;
Out := sum / INT_TO_REAL(count);
Full := (count >= n);
END_FUNCTION_BLOCK
