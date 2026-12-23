// 编码器跟踪剔除
FUNCTION_BLOCK FB_EncoderReject
// 按编码器行程跟踪不良品，到达剔除位置时发出触发，变速和停机不影响位置
// - 每周期用编码器增量更新剩余行程，最多同时跟踪 32 个，倒转时行程相应加回
// - 编码器会回绕时，计数范围设为 0 到 Modulo-1，并填写 Modulo
// - Trigger 只保持一个周期，电磁阀的吹气时间另用 TP 定时器
// - 位置误差约为一个扫描周期内的行程，高速线放入循环中断
VAR_INPUT
    Position        : DINT;                    // 编码器当前计数
    Modulo          : DINT;                    // 编码器一圈计数，0 表示不回绕
    Mark            : BOOL;                    // 不良品到达检测点（上升沿）
    Distance        : DINT;                    // 检测点到剔除点的计数，正数
    Reset           : BOOL;                    // 清空跟踪并清除错误
END_VAR
VAR_OUTPUT
    Trigger         : BOOL;                    // 剔除触发，保持一个周期
    Pending         : INT;                     // 正在跟踪的不良品个数
    NextDistance    : DINT;                    // 最近一个不良品的剩余计数，没有时为 0
    Total           : DINT;                    // 累计剔除个数，复位清零
    Overflow        : BOOL;                    // 跟踪已满，有不良品没有登记（锁存，用 Reset 清除）
END_VAR
VAR
    remain          : ARRAY[0..31] OF DINT;
    lastPos         : DINT;
    started         : BOOL;
    markOld         : BOOL;
END_VAR
VAR_TEMP
    delta           : DINT;
    kept            : INT;
    i               : INT;
END_VAR

Trigger := FALSE;
IF NOT started THEN
    lastPos := Position;
    started := TRUE;
END_IF;
delta := Position - lastPos;
lastPos := Position;
IF Modulo > 0 THEN
    IF delta > Modulo / 2 THEN
        delta := delta - Modulo;
    ELSIF delta < -(Modulo / 2) THEN
        delta := delta + Modulo;
    END_IF;
END_IF;

IF Reset THEN
    Pending := 0;
    Total := 0;
    Overflow := FALSE;
ELSE
    FOR i := 0 TO Pending - 1 DO
        remain[i] := remain[i] - delta;
    END_FOR;

    IF Mark AND NOT markOld THEN
        IF Pending < 32 THEN
            remain[Pending] := Distance;
            Pending := Pending + 1;
        ELSE
            Overflow := TRUE;
        END_IF;
    END_IF;

    // 到位的触发并移除，其余向前靠拢
    kept := 0;
    FOR i := 0 TO Pending - 1 DO
        IF remain[i] <= 0 THEN
            Trigger := TRUE;
            Total := Total + 1;
        ELSE
            remain[kept] := remain[i];
            kept := kept + 1;
        END_IF;
    END_FOR;
    Pending := kept;
END_IF;
markOld := Mark;

NextDistance := 0;
FOR i := 0 TO Pending - 1 DO
    IF (i = 0) OR (remain[i] < NextDistance) THEN
        NextDistance := remain[i];
    END_IF;
END_FOR;
END_FUNCTION_BLOCK
