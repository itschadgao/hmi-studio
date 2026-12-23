// 纯滞后延迟线
FUNCTION_BLOCK FB_DelayLine
// 把模拟量延后若干次采样输出，用于输送滞后补偿、前馈对齐和仿真对象
// - 每次调用采样一次，滞后时间 = Samples × 调用周期，须在固定周期任务中调用
// - 运行中可以改变 Samples，不清空历史
// - 历史不足时输出最早的一次采样，Valid 为 0
VAR_INPUT
    Value           : REAL;                    // 输入值
    Samples         : INT := 10;               // 滞后的采样次数 0~200
    Reset           : BOOL;                    // 清空历史
END_VAR
VAR_OUTPUT
    Out             : REAL;                    // 滞后后的值
    Valid           : BOOL;                    // 历史已够，输出有效
END_VAR
VAR
    buf             : ARRAY[0..200] OF REAL;
    wr              : INT;
    stored          : INT;
END_VAR
VAR_TEMP
    n               : INT;
    rd              : INT;
END_VAR

n := Samples;
IF n < 0 THEN
    n := 0;
ELSIF n > 200 THEN
    n := 200;
END_IF;
IF Reset THEN
    wr := 0;
    stored := 0;
END_IF;

buf[wr] := Value;
IF stored < 201 THEN
    stored := stored + 1;
END_IF;

Valid := (stored > n);
IF NOT Valid THEN
    n := stored - 1;
END_IF;
rd := wr - n;
IF rd < 0 THEN
    rd := rd + 201;
END_IF;
Out := buf[rd];

wr := wr + 1;
IF wr > 200 THEN
    wr := 0;
END_IF;
END_FUNCTION_BLOCK
