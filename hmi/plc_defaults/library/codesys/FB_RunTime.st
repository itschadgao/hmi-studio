// 设备运行时间 / 启动次数统计
FUNCTION_BLOCK FB_RunTime
// 设备运行时间 / 启动次数统计
// - 毫秒级累加，不丢失不足 1 秒的部分
// - 可预置运行小时数（例如更换 PLC 后继承旧数据）
// - 断电保持：TIA 中把背景数据块设为保持；CODESYS 中把实例声明在 VAR_RETAIN
// 调用要求：固定周期任务中调用，CycleTime 等于任务周期。
VAR_INPUT
    Running         : BOOL;                  // 设备运行反馈
    Reset           : BOOL;                  // 清零（时间和次数）
    Preset          : BOOL;                  // 预置运行时间
    PresetHours     : REAL;                  // 预置小时数
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    TotalSeconds    : DINT;                  // 累计运行秒数
    Hours           : REAL;                  // 累计运行小时
    StartCount      : DINT;                  // 启动次数
END_VAR
VAR
    msAcc           : DINT;
    prevRun         : BOOL;
END_VAR

IF Reset THEN
    TotalSeconds := 0;
    msAcc := 0;
    StartCount := 0;
ELSIF Preset THEN
    TotalSeconds := REAL_TO_DINT(PresetHours * 3600.0);
    msAcc := 0;
END_IF;

IF Running THEN
    msAcc := msAcc + TIME_TO_DINT(CycleTime);
    IF msAcc >= 1000 THEN
        TotalSeconds := TotalSeconds + msAcc / 1000;
        msAcc := msAcc MOD 1000;
    END_IF;
    IF NOT prevRun THEN
        StartCount := StartCount + 1;
    END_IF;
END_IF;
prevRun := Running;

Hours := DINT_TO_REAL(TotalSeconds) / 3600.0;
END_FUNCTION_BLOCK
