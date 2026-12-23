// 工件数据队列
FUNCTION_BLOCK FB_FifoTrack
// 先进先出队列，最多 64 件，每件携带编号、类型、数值和不良标记，用于输送线工件跟踪
// - Push、Pop 按上升沿执行；同一周期先取出再写入，队列已满时也能同时进出
// - 队列已满时拒绝写入，不覆盖旧数据
// - 修改 Depth 或 Reset 会清空队列
VAR_INPUT
    Push            : BOOL;                    // 写入 Value（上升沿）
    Value           : UDT_TrackItem;           // 要写入的数据
    Pop             : BOOL;                    // 取出最早的数据到 Item（上升沿）
    Depth           : INT := 64;               // 队列长度 1~64
    Reset           : BOOL;                    // 清空队列并清除错误
END_VAR
VAR_OUTPUT
    Item            : UDT_TrackItem;           // 最近一次取出的数据
    PopDone         : BOOL;                    // 取出成功，保持一个周期
    First           : UDT_TrackItem;           // 队首数据，不取出，队列空时各项为 0
    Count           : INT;                     // 当前个数
    Empty           : BOOL;                    // 队列空
    Full            : BOOL;                    // 队列满
    PushError       : BOOL;                    // 队列满，写入被拒绝，下次写入成功或复位后清除
    PopError        : BOOL;                    // 队列空，没有取到数据，下次取出成功或复位后清除
END_VAR
VAR
    buf             : ARRAY[0..63] OF UDT_TrackItem;
    blank           : UDT_TrackItem;
    rd              : INT;
    lastDepth       : INT;
    pushOld         : BOOL;
    popOld          : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    wr              : INT;
END_VAR

n := Depth;
IF n < 1 THEN
    n := 1;
ELSIF n > 64 THEN
    n := 64;
END_IF;

PopDone := FALSE;
IF Reset OR (n <> lastDepth) THEN
    rd := 0;
    Count := 0;
    Item := blank;
    PushError := FALSE;
    PopError := FALSE;
    lastDepth := n;
END_IF;

IF NOT Reset THEN
    IF Pop AND NOT popOld THEN
        IF Count > 0 THEN
            Item := buf[rd];
            rd := rd + 1;
            IF rd >= n THEN
                rd := 0;
            END_IF;
            Count := Count - 1;
            PopDone := TRUE;
            PopError := FALSE;
        ELSE
            PopError := TRUE;
        END_IF;
    END_IF;

    IF Push AND NOT pushOld THEN
        IF Count < n THEN
            wr := rd + Count;
            IF wr >= n THEN
                wr := wr - n;
            END_IF;
            buf[wr] := Value;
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
    First := buf[rd];
ELSE
    First := blank;
END_IF;
Empty := (Count = 0);
Full := (Count >= n);
END_FUNCTION_BLOCK
