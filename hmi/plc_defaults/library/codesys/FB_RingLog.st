// 环形数据记录
FUNCTION_BLOCK FB_RingLog
// 保存最近 128 个数值，写满后覆盖最旧的，用于报警前后数据和产品抽检记录
// - 读取时 ReadBack 为 0 表示最新一条，1 表示上一条，以此类推
VAR_INPUT
    Record          : BOOL;                    // 记录 Value（上升沿）
    Value           : REAL;                    // 要记录的数值
    ReadBack        : INT;                     // 往回读第几条，0 为最新
    Reset           : BOOL;                    // 清空记录
END_VAR
VAR_OUTPUT
    ReadValue       : REAL;                    // 读出的数值，无效时为 0
    ReadValid       : BOOL;                    // 该条记录存在
    Count           : INT;                     // 已保存条数，最多 128
    Total           : DINT;                    // 累计记录次数
END_VAR
VAR
    buf             : ARRAY[0..127] OF REAL;
    wr              : INT;
    recordOld       : BOOL;
END_VAR
VAR_TEMP
    rd              : INT;
END_VAR

IF Reset THEN
    wr := 0;
    Count := 0;
    Total := 0;
ELSIF Record AND NOT recordOld THEN
    buf[wr] := Value;
    wr := wr + 1;
    IF wr > 127 THEN
        wr := 0;
    END_IF;
    IF Count < 128 THEN
        Count := Count + 1;
    END_IF;
    Total := Total + 1;
END_IF;
recordOld := Record;

ReadValid := (ReadBack >= 0) AND (ReadBack < Count);
IF ReadValid THEN
    rd := wr - 1 - ReadBack;
    IF rd < 0 THEN
        rd := rd + 128;
    END_IF;
    ReadValue := buf[rd];
ELSE
    ReadValue := 0.0;
END_IF;
END_FUNCTION_BLOCK
