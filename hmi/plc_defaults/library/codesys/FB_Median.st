// 中值滤波
FUNCTION_BLOCK FB_Median
// 中值滤波（窗口 1~15 个采样）
// - 取最近 N 个采样的中位数，能有效剔除偶发尖峰/毛刺（脉冲干扰）
// - 样本数为偶数时取中间两个数的平均
// - 修改 WindowSize 或 Reset 会清空缓冲区
VAR_INPUT
    Value           : REAL;                  // 输入值
    WindowSize      : INT := 5;              // 窗口长度 1~15，建议取奇数
    Reset           : BOOL;                  // 清空缓冲区
END_VAR
VAR_OUTPUT
    Out             : REAL;                  // 中值
    Full            : BOOL;                  // 缓冲区已填满
END_VAR
VAR
    buf             : ARRAY[0..14] OF REAL;
    idx             : INT;
    count           : INT;
    lastWin         : INT;
END_VAR
VAR_TEMP
    tmp             : ARRAY[0..14] OF REAL;
    n               : INT;
    i               : INT;
    j               : INT;
    mid             : INT;
    swapVal         : REAL;
END_VAR

n := WindowSize;
IF n < 1 THEN
    n := 1;
ELSIF n > 15 THEN
    n := 15;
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

// 复制后冒泡排序（N <= 15，运算量很小）
FOR i := 0 TO count - 1 DO
    tmp[i] := buf[i];
END_FOR;
FOR i := 0 TO count - 2 DO
    FOR j := 0 TO count - 2 - i DO
        IF tmp[j] > tmp[j + 1] THEN
            swapVal := tmp[j];
            tmp[j] := tmp[j + 1];
            tmp[j + 1] := swapVal;
        END_IF;
    END_FOR;
END_FOR;

mid := count / 2;
IF (count MOD 2) = 0 THEN
    Out := (tmp[mid - 1] + tmp[mid]) * 0.5;
ELSE
    Out := tmp[mid];
END_IF;
Full := (count >= n);
END_FUNCTION_BLOCK
