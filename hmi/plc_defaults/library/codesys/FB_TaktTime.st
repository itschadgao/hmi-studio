// 节拍与产量统计
FUNCTION_BLOCK FB_TaktTime
// 统计单件节拍、最近若干件的平均节拍和小时产量
// - 须在固定周期任务中调用，CycleTime 等于任务周期
// - 第一件只作为计时起点，从第二件开始有节拍
VAR_INPUT
    Part            : BOOL;                    // 完成一件（上升沿）
    Running         : BOOL := TRUE;            // 设备运行，为 0 时暂停计时
    WindowSize      : INT := 10;               // 平均的件数 1~20
    CycleTime       : TIME := T#10MS;          // 任务周期
    Reset           : BOOL;                    // 清零
END_VAR
VAR_OUTPUT
    LastTakt        : REAL;                    // 上一件节拍，单位 s
    AvgTakt         : REAL;                    // 平均节拍，单位 s
    PerHour         : REAL;                    // 按平均节拍折算的小时产量，单位 件/h
    Elapsed         : REAL;                    // 当前件已用时间，单位 s
    Count           : DINT;                    // 累计件数
END_VAR
VAR
    buf             : ARRAY[0..19] OF REAL;
    wr              : INT;
    stored          : INT;
    lastWin         : INT;
    ticksMs         : DINT;
    partOld         : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
    sum             : REAL;
END_VAR

n := WindowSize;
IF n < 1 THEN
    n := 1;
ELSIF n > 20 THEN
    n := 20;
END_IF;

IF Reset THEN
    Count := 0;
    ticksMs := 0;
    LastTakt := 0.0;
END_IF;
IF Reset OR (n <> lastWin) THEN
    wr := 0;
    stored := 0;
    lastWin := n;
    AvgTakt := 0.0;
    PerHour := 0.0;
END_IF;

// 用整数毫秒累计，避免长时间后 REAL 丢失小数；24 h 后停止累计
IF Running AND (Count > 0) AND (ticksMs < 86400000) THEN
    ticksMs := ticksMs + TIME_TO_DINT(CycleTime);
END_IF;

IF Part AND NOT partOld AND NOT Reset THEN
    IF Count > 0 THEN
        LastTakt := DINT_TO_REAL(ticksMs) * 0.001;
        buf[wr] := LastTakt;
        wr := wr + 1;
        IF wr >= n THEN
            wr := 0;
        END_IF;
        IF stored < n THEN
            stored := stored + 1;
        END_IF;
        sum := 0.0;
        FOR i := 0 TO stored - 1 DO
            sum := sum + buf[i];
        END_FOR;
        AvgTakt := sum / INT_TO_REAL(stored);
        IF AvgTakt > 0.0 THEN
            PerHour := 3600.0 / AvgTakt;
        ELSE
            PerHour := 0.0;
        END_IF;
    END_IF;
    Count := Count + 1;
    ticksMs := 0;
END_IF;
partOld := Part;
Elapsed := DINT_TO_REAL(ticksMs) * 0.001;
END_FUNCTION_BLOCK
