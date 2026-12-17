// 模拟量输出反标定
FUNCTION_BLOCK FB_Unscale
// 模拟量输出反标定（工程量 -> 原始码值），用于 AO 通道
// - 默认 0~100 -> 0~27648（西门子 AO 满量程）
// - 输出码值始终限制在 RawLow~RawHigh 之间
VAR_INPUT
    Value           : REAL;                  // 工程量
    EngLow          : REAL := 0.0;           // 工程量下限
    EngHigh         : REAL := 100.0;         // 工程量上限
    RawLow          : REAL := 0.0;           // 原始码值下限
    RawHigh         : REAL := 27648.0;       // 原始码值上限
END_VAR
VAR_OUTPUT
    RawValue        : INT;                   // 写入 AO 通道的码值
    ParamError      : BOOL;                  // 参数错误：EngHigh = EngLow
END_VAR
VAR_TEMP
    r               : REAL;
    lo              : REAL;
    hi              : REAL;
END_VAR

ParamError := (EngHigh = EngLow);
IF ParamError THEN
    r := RawLow;
ELSE
    r := (Value - EngLow) / (EngHigh - EngLow) * (RawHigh - RawLow) + RawLow;
END_IF;

IF RawLow <= RawHigh THEN
    lo := RawLow;
    hi := RawHigh;
ELSE
    lo := RawHigh;
    hi := RawLow;
END_IF;
IF r < lo THEN
    r := lo;
ELSIF r > hi THEN
    r := hi;
END_IF;
RawValue := REAL_TO_INT(r);
END_FUNCTION_BLOCK
