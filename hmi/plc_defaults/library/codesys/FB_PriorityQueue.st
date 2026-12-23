// 优先级队列
FUNCTION_BLOCK FB_PriorityQueue
// 优先级队列，最多 32 个任务，用于 AGV、堆垛机和共用机械手的任务调度
// - 取出时优先级数值大的先出，优先级相同的先到先出
// - Push、Pop 按上升沿执行；同一周期先取出再写入
VAR_INPUT
    Push            : BOOL;                    // 写入任务（上升沿）
    Value           : DINT;                    // 任务编号
    Priority        : INT;                     // 优先级，数值越大越先取出
    Pop             : BOOL;                    // 取出一个任务到 Item（上升沿）
    Reset           : BOOL;                    // 清空队列并清除错误
END_VAR
VAR_OUTPUT
    Item            : DINT;                    // 最近一次取出的任务编号
    ItemPriority    : INT;                     // 最近一次取出任务的优先级
    PopDone         : BOOL;                    // 取出成功，保持一个周期
    Count           : INT;                     // 当前个数
    Empty           : BOOL;                    // 队列空
    Full            : BOOL;                    // 队列满
    PushError       : BOOL;                    // 队列满，写入被拒绝，下次写入成功或复位后清除
    PopError        : BOOL;                    // 队列空，没有取到任务，下次取出成功或复位后清除
END_VAR
VAR
    vals            : ARRAY[0..31] OF DINT;
    prios           : ARRAY[0..31] OF INT;
    pushOld         : BOOL;
    popOld          : BOOL;
END_VAR
VAR_TEMP
    best            : INT;
    i               : INT;
END_VAR

PopDone := FALSE;
IF Reset THEN
    Count := 0;
    Item := 0;
    ItemPriority := 0;
    PushError := FALSE;
    PopError := FALSE;
ELSE
    IF Pop AND NOT popOld THEN
        IF Count > 0 THEN
            // 数组按到达顺序存放，只在更大时替换，保证同级先到先出
            best := 0;
            FOR i := 1 TO Count - 1 DO
                IF prios[i] > prios[best] THEN
                    best := i;
                END_IF;
            END_FOR;
            Item := vals[best];
            ItemPriority := prios[best];
            FOR i := best TO Count - 2 DO
                vals[i] := vals[i + 1];
                prios[i] := prios[i + 1];
            END_FOR;
            Count := Count - 1;
            PopDone := TRUE;
            PopError := FALSE;
        ELSE
            PopError := TRUE;
        END_IF;
    END_IF;

    IF Push AND NOT pushOld THEN
        IF Count < 32 THEN
            vals[Count] := Value;
            prios[Count] := Priority;
            Count := Count + 1;
            PushError := FALSE;
        ELSE
            PushError := TRUE;
        END_IF;
    END_IF;
END_IF;
pushOld := Push;
popOld := Pop;
Empty := (Count = 0);
Full := (Count >= 32);
END_FUNCTION_BLOCK
