// 工位移位跟踪
FUNCTION_BLOCK FB_ShiftTrack
// 按工位移动工件数据，最多 32 个工位，用于转盘、步进输送和多工位装配
// - Shift 上升沿整体前移一个工位：NewItem 进入 1 号工位，末工位的数据移到 OutItem
// - MarkNg 上升沿把指定工位标为不良；同一周期先标记再移位
VAR_INPUT
    Shift           : BOOL;                    // 前移一个工位（上升沿）
    NewItem         : UDT_TrackItem;           // 进入 1 号工位的工件数据
    Stations        : INT := 8;                // 工位数 1~32
    MarkNg          : BOOL;                    // 把 NgStation 工位的工件标为不良（上升沿）
    NgStation       : INT;                     // 要标记的工位号，从 1 开始
    Reset           : BOOL;                    // 清空全部工位
END_VAR
VAR_OUTPUT
    Items           : ARRAY[1..32] OF UDT_TrackItem; // 各工位的工件数据
    OutItem         : UDT_TrackItem;           // 最近一次移出末工位的工件数据
    OutValid        : BOOL;                    // 本周期移出了一个工件，保持一个周期
    Count           : INT;                     // 当前在线工件数
END_VAR
VAR
    blank           : UDT_TrackItem;
    shiftOld        : BOOL;
    markOld         : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
END_VAR

n := Stations;
IF n < 1 THEN
    n := 1;
ELSIF n > 32 THEN
    n := 32;
END_IF;

OutValid := FALSE;
IF Reset THEN
    FOR i := 1 TO 32 DO
        Items[i] := blank;
    END_FOR;
    OutItem := blank;
ELSE
    IF MarkNg AND NOT markOld THEN
        IF (NgStation >= 1) AND (NgStation <= n) THEN
            IF Items[NgStation].Present THEN
                Items[NgStation].Ng := TRUE;
            END_IF;
        END_IF;
    END_IF;

    IF Shift AND NOT shiftOld THEN
        OutItem := Items[n];
        OutValid := OutItem.Present;
        FOR i := n TO 2 BY -1 DO
            Items[i] := Items[i - 1];
        END_FOR;
        Items[1] := NewItem;
    END_IF;

    // 工位数改小后，多出的工位不再保留数据
    FOR i := n + 1 TO 32 DO
        Items[i] := blank;
    END_FOR;
END_IF;
shiftOld := Shift;
markOld := MarkNg;

Count := 0;
FOR i := 1 TO n DO
    IF Items[i].Present THEN
        Count := Count + 1;
    END_IF;
END_FOR;
END_FUNCTION_BLOCK
