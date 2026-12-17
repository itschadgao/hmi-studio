// 一阶低通滤波
FUNCTION_BLOCK FB_LowPass
// 一阶惯性（低通）滤波：Out(k) = Out(k-1) + dtS/(T+dtS) * (Value - Out(k-1))
// - 用于抑制模拟量的高频噪声，T 越大越平滑、滞后越大
// - 首次使能时输出直接等于输入，避免从 0 开始爬升
// 调用要求：固定周期任务中调用，CycleTime 等于任务周期。
VAR_INPUT
    Enable          : BOOL := TRUE;          // FALSE 时输出直接等于输入
    Value           : REAL;                  // 输入值
    TimeConst       : TIME := T#1S;          // 滤波时间常数 T
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    Out             : REAL;                  // 滤波输出
END_VAR
VAR
    initDone        : BOOL;
END_VAR
VAR_TEMP
    dtS             : REAL;
    tc              : REAL;
END_VAR

dtS := DINT_TO_REAL(TIME_TO_DINT(CycleTime)) * 0.001;
tc := DINT_TO_REAL(TIME_TO_DINT(TimeConst)) * 0.001;

IF (NOT Enable) OR (NOT initDone) THEN
    Out := Value;
    initDone := Enable;
ELSIF (tc + dtS) > 0.0 THEN
    Out := Out + dtS / (tc + dtS) * (Value - Out);
ELSE
    Out := Value;
END_IF;
END_FUNCTION_BLOCK
