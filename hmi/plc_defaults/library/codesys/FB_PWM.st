// 时间比例输出（慢速 PWM）
FUNCTION_BLOCK FB_PWM
// 时间比例输出（慢速 PWM）
// - 把 0~100% 的连续输出（如 PID 输出）转换为开关量，驱动 SSR 加热、电磁阀等
// - MinPulse：比最小脉宽还短的通/断时间会被取消，保护执行器
// 译注：周期中途改变 Duty 会立即生效，这时可能出现短于 MinPulse 的脉冲
// 调用要求：固定周期任务中调用，CycleTime 等于任务周期，且远小于 Period。
VAR_INPUT
    Enable          : BOOL := TRUE;          // 输出使能
    Duty            : REAL;                  // 占空比 0~100 %
    Period          : TIME := T#2S;          // 周期
    MinPulse        : TIME := T#0MS;         // 最小通/断时间
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    Out             : BOOL;                  // 开关量输出
END_VAR
VAR
    tAcc            : REAL;
END_VAR
VAR_TEMP
    dtS             : REAL;
    periodS         : REAL;
    minS            : REAL;
    onS             : REAL;
    d               : REAL;
END_VAR

dtS      := DINT_TO_REAL(TIME_TO_DINT(CycleTime)) * 0.001;
periodS := DINT_TO_REAL(TIME_TO_DINT(Period)) * 0.001;
minS    := DINT_TO_REAL(TIME_TO_DINT(MinPulse)) * 0.001;

IF (NOT Enable) OR (periodS <= 0.0) THEN
    Out := FALSE;
    tAcc := 0.0;
ELSE
    d := Duty;
    IF d < 0.0 THEN
        d := 0.0;
    ELSIF d > 100.0 THEN
        d := 100.0;
    END_IF;
    onS := d * 0.01 * periodS;
    IF onS < minS THEN
        onS := 0.0;
    ELSIF (periodS - onS) < minS THEN
        onS := periodS;
    END_IF;

    Out := (tAcc < onS);

    tAcc := tAcc + dtS;
    IF tAcc >= periodS THEN
        tAcc := tAcc - periodS;
        IF tAcc >= periodS THEN
            tAcc := 0.0;
        END_IF;
    END_IF;
END_IF;
END_FUNCTION_BLOCK
