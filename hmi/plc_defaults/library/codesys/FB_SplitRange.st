// 分程控制
FUNCTION_BLOCK FB_SplitRange
// 分程控制：把一个 0~100% 控制输出分成 A、B 两段
// - Value 在 0~SplitPoint 之间：OutA 从 0 变到 100，OutB = 0
// - Value 在 SplitPoint~100 之间：OutA = 100，OutB 从 0 变到 100
// - InvertA / InvertB 反转对应输出，例如冷热分程：A=冷却阀(反向)、B=加热阀
VAR_INPUT
    Value           : REAL;                  // 控制器输出 0~100 %
    SplitPoint      : REAL := 50.0;          // 分程点 (0~100 之间，不含端点)
    InvertA         : BOOL;                  // 反转 A 段输出
    InvertB         : BOOL;                  // 反转 B 段输出
END_VAR
VAR_OUTPUT
    OutA            : REAL;                  // A 段输出 0~100 %
    OutB            : REAL;                  // B 段输出 0~100 %
    ParamError      : BOOL;                  // 分程点不在 (0,100)
END_VAR
VAR_TEMP
    a               : REAL;
    b               : REAL;
END_VAR

ParamError := (SplitPoint <= 0.0) OR (SplitPoint >= 100.0);
IF ParamError THEN
    a := 0.0;
    b := 0.0;
ELSE
    a := Value / SplitPoint * 100.0;
    b := (Value - SplitPoint) / (100.0 - SplitPoint) * 100.0;
END_IF;

IF a < 0.0 THEN
    a := 0.0;
ELSIF a > 100.0 THEN
    a := 100.0;
END_IF;
IF b < 0.0 THEN
    b := 0.0;
ELSIF b > 100.0 THEN
    b := 100.0;
END_IF;

IF InvertA THEN
    a := 100.0 - a;
END_IF;
IF InvertB THEN
    b := 100.0 - b;
END_IF;
OutA := a;
OutB := b;
END_FUNCTION_BLOCK
