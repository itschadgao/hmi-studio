// 斜坡发生器 / 速率限制器
FUNCTION_BLOCK FB_Ramp
// 斜坡发生器 / 速率限制器
// - 输出以设定的上升/下降速率（单位/秒）逼近目标值，常用于设定值缓变、变频器加减速
// - Preset 可把输出强制为指定值（例如从当前实际转速开始爬坡）
// - Hold 冻结输出
// 调用要求：固定周期任务中调用，CycleTime 等于任务周期。
VAR_INPUT
    Enable          : BOOL;                  // 使能；FALSE 时输出直接跟随目标值
    Target          : REAL;                  // 目标值
    RiseRate        : REAL := 10.0;          // 上升速率 单位/秒；<= 0 表示不限制
    FallRate        : REAL := 10.0;          // 下降速率 单位/秒；<= 0 表示不限制
    Hold            : BOOL;                  // 保持当前输出
    Preset          : BOOL;                  // 强制输出 = PresetValue（优先级最高）
    PresetValue     : REAL;                  // Preset 有效时的强制输出值
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    Out             : REAL;                  // 斜坡输出
    Busy            : BOOL;                  // 正在爬坡
    Reached         : BOOL;                  // 已到达目标值
END_VAR
VAR_TEMP
    dtS             : REAL;
    delta           : REAL;
    stepVal         : REAL;
END_VAR

dtS := DINT_TO_REAL(TIME_TO_DINT(CycleTime)) * 0.001;

IF Preset THEN
    Out := PresetValue;
ELSIF NOT Enable THEN
    Out := Target;
ELSIF NOT Hold THEN
    delta := Target - Out;
    IF delta > 0.0 THEN
        IF RiseRate > 0.0 THEN
            stepVal := RiseRate * dtS;
            IF delta > stepVal THEN
                Out := Out + stepVal;
            ELSE
                Out := Target;
            END_IF;
        ELSE
            Out := Target;
        END_IF;
    ELSIF delta < 0.0 THEN
        IF FallRate > 0.0 THEN
            stepVal := FallRate * dtS;
            IF (-delta) > stepVal THEN
                Out := Out - stepVal;
            ELSE
                Out := Target;
            END_IF;
        ELSE
            Out := Target;
        END_IF;
    END_IF;
END_IF;

Reached := (Out = Target);
Busy := Enable AND (NOT Reached) AND (NOT Hold) AND (NOT Preset);
END_FUNCTION_BLOCK
