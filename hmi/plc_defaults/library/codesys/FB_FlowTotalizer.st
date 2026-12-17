// 流量累积器（梯形积分）
FUNCTION_BLOCK FB_FlowTotalizer
// 流量累积器（梯形积分）
// - TimeBase = 流量单位对应的秒数：m3/h -> 3600，L/min -> 60，kg/s -> 1
// - 小流量切除：低于 LowCutoff 的流量（含负流量）按 0 计
// - 累积值用 LREAL，长时间累积不丢精度
// - 断电保持：TIA 中把背景数据块的 Total 设为保持；CODESYS 中把实例声明在 VAR_RETAIN
// 调用要求：固定周期任务中调用，CycleTime 等于任务周期。
VAR_INPUT
    Enable          : BOOL := TRUE;          // 累积使能
    Flow            : REAL;                  // 瞬时流量
    TimeBase        : REAL := 3600.0;        // 流量单位对应秒数
    LowCutoff       : REAL := 0.0;           // 小流量切除值
    Reset           : BOOL;                  // 清零
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    Total           : LREAL;                 // 累积量
    TotalReal       : REAL;                  // 累积量（REAL，便于 HMI 显示）
END_VAR
VAR
    prevFlow        : REAL;
    initDone        : BOOL;
END_VAR
VAR_TEMP
    dtS             : REAL;
    f               : REAL;
END_VAR

dtS := DINT_TO_REAL(TIME_TO_DINT(CycleTime)) * 0.001;

f := Flow;
IF f < LowCutoff THEN
    f := 0.0;
END_IF;

IF Reset THEN
    Total := 0.0;
END_IF;

IF Enable AND (TimeBase > 0.0) THEN
    IF NOT initDone THEN
        prevFlow := f;
        initDone := TRUE;
    END_IF;
    Total := Total + REAL_TO_LREAL((f + prevFlow) * 0.5 * dtS / TimeBase);
    prevFlow := f;
ELSE
    initDone := FALSE;
END_IF;

TotalReal := LREAL_TO_REAL(Total);
END_FUNCTION_BLOCK
