// 共用设备仲裁
FUNCTION_BLOCK FB_Arbiter
// 多个工位共用一台设备时轮流分配使用权，最多 8 个请求方，用于机械手、升降机和共用通道
// - 使用权保持到该请求方撤销请求，不会中途抢走
// - 从上次使用者的下一个开始查找，任何一方都不会一直排不上
// - 释放后隔一个周期再分配，保证两方的许可不会相接
VAR_INPUT
    Request         : ARRAY[1..8] OF BOOL;     // 各方的使用请求，用完后撤销
    Enable          : BOOL := TRUE;            // 允许分配，为 0 时只保留现有使用权
    Reset           : BOOL;                    // 收回使用权
END_VAR
VAR_OUTPUT
    Grant           : ARRAY[1..8] OF BOOL;     // 各方的使用许可，同时只有一个
    Owner           : INT;                     // 当前使用者 1~8，0 表示空闲
    Waiting         : INT;                     // 正在排队的个数
END_VAR
VAR
    lastOwner       : INT;
END_VAR
VAR_TEMP
    i               : INT;
    k               : INT;
    released        : BOOL;
END_VAR

released := FALSE;
IF Reset THEN
    Owner := 0;
    released := TRUE;
ELSIF Owner > 0 THEN
    IF NOT Request[Owner] THEN
        Owner := 0;
        released := TRUE;
    END_IF;
END_IF;

IF Enable AND (Owner = 0) AND NOT released THEN
    k := lastOwner;
    FOR i := 1 TO 8 DO
        k := k + 1;
        IF k > 8 THEN
            k := 1;
        END_IF;
        IF Request[k] THEN
            Owner := k;
            lastOwner := k;
            EXIT;
        END_IF;
    END_FOR;
END_IF;

Waiting := 0;
FOR i := 1 TO 8 DO
    Grant[i] := (Owner = i);
    IF Request[i] AND (Owner <> i) THEN
        Waiting := Waiting + 1;
    END_IF;
END_FOR;
END_FUNCTION_BLOCK
