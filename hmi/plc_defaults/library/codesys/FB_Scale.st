// 模拟量输入标定
FUNCTION_BLOCK FB_Scale
// 模拟量输入标定（原始码值 -> 工程量）+ 断线/超量程诊断
// - 默认参数对应西门子 4~20mA 通道：0 = 4mA，27648 = 20mA
// - 默认故障限按 NAMUR NE43：< 3.6mA（-691）或 > 21mA（29376）判为故障
// 0~10V / 0~20mA 等通道请按需修改 FaultLow/FaultHigh
// - 故障时输出保持最后有效值，或输出替代值
// - 支持工程量反向（EngLow > EngHigh）
VAR_INPUT
    RawValue        : INT;                   // 通道原始值
    RawLow          : REAL := 0.0;           // 原始值下限
    RawHigh         : REAL := 27648.0;       // 原始值上限
    EngLow          : REAL := 0.0;           // 工程量下限
    EngHigh         : REAL := 100.0;         // 工程量上限
    FaultLow        : REAL := -691.0;        // 低于此值判断线/欠量程
    FaultHigh       : REAL := 29376.0;       // 高于此值判短路/超量程
    Clamp           : BOOL := TRUE;          // 输出限制在工程量范围内
    UseSubstitute   : BOOL;                  // 故障时输出替代值（否则保持最后有效值）
    SubstituteValue : REAL;                  // 故障且启用替代时的输出值
END_VAR
VAR_OUTPUT
    Value           : REAL;                  // 工程量
    Fault           : BOOL;                  // 断线/超量程
    ParamError      : BOOL;                  // 参数错误：RawHigh = RawLow
END_VAR
VAR
    lastGood        : REAL;
END_VAR
VAR_TEMP
    r               : REAL;
    v               : REAL;
    lo              : REAL;
    hi              : REAL;
END_VAR

r := INT_TO_REAL(RawValue);
ParamError := (RawHigh = RawLow);
Fault := (r < FaultLow) OR (r > FaultHigh);

IF ParamError THEN
    v := EngLow;
ELSE
    v := (r - RawLow) / (RawHigh - RawLow) * (EngHigh - EngLow) + EngLow;
    IF Clamp THEN
        IF EngLow <= EngHigh THEN
            lo := EngLow;
            hi := EngHigh;
        ELSE
            lo := EngHigh;
            hi := EngLow;
        END_IF;
        IF v < lo THEN
            v := lo;
        ELSIF v > hi THEN
            v := hi;
        END_IF;
    END_IF;
END_IF;

IF Fault THEN
    IF UseSubstitute THEN
        Value := SubstituteValue;
    ELSE
        Value := lastGood;
    END_IF;
ELSE
    Value := v;
    lastGood := v;
END_IF;
END_FUNCTION_BLOCK
