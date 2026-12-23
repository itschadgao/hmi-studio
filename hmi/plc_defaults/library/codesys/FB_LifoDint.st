// 后进先出栈（整数）
FUNCTION_BLOCK FB_LifoDint
// 后进先出栈，最多 64 个 DINT，用于料架叠放、托盘堆叠和返回路径
// - Push、Pop 按上升沿执行；同一周期先取出再写入
// - 修改 Depth 或 Reset 会清空
VAR_INPUT
    Push            : BOOL;                    // 压入 Value（上升沿）
    Value           : DINT;                    // 要压入的数据
    Pop             : BOOL;                    // 取出最后压入的数据到 Item（上升沿）
    Depth           : INT := 64;               // 栈深度 1~64
    Reset           : BOOL;                    // 清空并清除错误
END_VAR
VAR_OUTPUT
    Item            : DINT;                    // 最近一次取出的数据
    PopDone         : BOOL;                    // 取出成功，保持一个周期
    Top             : DINT;                    // 栈顶数据，不取出，栈空时为 0
    Count           : INT;                     // 当前个数
    Empty           : BOOL;                    // 栈空
    Full            : BOOL;                    // 栈满
    PushError       : BOOL;                    // 栈满，压入被拒绝，下次压入成功或复位后清除
    PopError        : BOOL;                    // 栈空，没有取到数据，下次取出成功或复位后清除
END_VAR
VAR
    buf             : ARRAY[0..63] OF DINT;
    lastDepth       : INT;
    pushOld         : BOOL;
    popOld          : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
END_VAR

n := Depth;
IF n < 1 THEN
    n := 1;
ELSIF n > 64 THEN
    n := 64;
END_IF;

PopDone := FALSE;
IF Reset OR (n <> lastDepth) THEN
    Count := 0;
    Item := 0;
    PushError := FALSE;
    PopError := FALSE;
    lastDepth := n;
END_IF;

IF NOT Reset THEN
    IF Pop AND NOT popOld THEN
        IF Count > 0 THEN
            Count := Count - 1;
            Item := buf[Count];
            PopDone := TRUE;
            PopError := FALSE;
        ELSE
            PopError := TRUE;
        END_IF;
    END_IF;

    IF Push AND NOT pushOld THEN
        IF Count < n THEN
            buf[Count] := Value;
            Count := Count + 1;
            PushError := FALSE;
        ELSE
            PushError := TRUE;
        END_IF;
    END_IF;
END_IF;
pushOld := Push;
popOld := Pop;

IF Count > 0 THEN
    Top := buf[Count - 1];
ELSE
    Top := 0;
END_IF;
Empty := (Count = 0);
Full := (Count >= n);
END_FUNCTION_BLOCK
