// 数字量滤波（去抖）
FUNCTION_BLOCK FB_Debounce
// 数字量滤波（去抖）
// - 输入保持为 1 达到 OnDelay 后输出才变 1；保持为 0 达到 OffDelay 后输出才变 0
// - 用于按钮、限位开关、液位开关、浮球等抖动信号
// - 内部使用 TON，可在任意 OB/任务中调用
VAR_INPUT
    Signal          : BOOL;                  // 原始信号
    OnDelay         : TIME := T#50MS;        // 接通确认时间
    OffDelay        : TIME := T#50MS;        // 断开确认时间
END_VAR
VAR_OUTPUT
    Out             : BOOL;                  // 滤波后的信号
END_VAR
VAR
    tonOn           : TON;
    tonOff          : TON;
END_VAR

tonOn(IN := Signal AND (NOT Out), PT := OnDelay);
tonOff(IN := (NOT Signal) AND Out, PT := OffDelay);

IF tonOn.Q THEN
    Out := TRUE;
ELSIF tonOff.Q THEN
    Out := FALSE;
END_IF;
END_FUNCTION_BLOCK
