// 重复编号检查
FUNCTION_BLOCK FB_DupCheck
// 检查编号是否在最近 N 件中出现过，用于扫码防重、防止重复上料和重复过站
// - 新编号自动登记，重复编号不再登记；登记满后淘汰最早的
// - 修改 Depth 或 Reset 会清空登记
VAR_INPUT
    Check           : BOOL;                    // 检查 Code（上升沿）
    Code            : DINT;                    // 工件编号，字符串条码需先转为数字
    Depth           : INT := 100;              // 比对最近多少件 1~100
    Reset           : BOOL;                    // 清空登记和结果
END_VAR
VAR_OUTPUT
    Done            : BOOL;                    // 检查完成，保持一个周期
    Duplicate       : BOOL;                    // 编号重复，保持到下次检查
    PiecesAgo       : INT;                     // 在往前第几件登记过，1 为上一件，不重复时为 0
    Count           : INT;                     // 已登记个数
END_VAR
VAR
    buf             : ARRAY[0..99] OF DINT;
    wr              : INT;
    lastDepth       : INT;
    checkOld        : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
    rd              : INT;
END_VAR

n := Depth;
IF n < 1 THEN
    n := 1;
ELSIF n > 100 THEN
    n := 100;
END_IF;

Done := FALSE;
IF Reset OR (n <> lastDepth) THEN
    wr := 0;
    Count := 0;
    Duplicate := FALSE;
    PiecesAgo := 0;
    lastDepth := n;
END_IF;

IF Check AND NOT checkOld AND NOT Reset THEN
    Duplicate := FALSE;
    PiecesAgo := 0;
    rd := wr;
    FOR i := 1 TO Count DO
        rd := rd - 1;
        IF rd < 0 THEN
            rd := n - 1;
        END_IF;
        IF buf[rd] = Code THEN
            Duplicate := TRUE;
            PiecesAgo := i;
            EXIT;
        END_IF;
    END_FOR;
    IF NOT Duplicate THEN
        buf[wr] := Code;
        wr := wr + 1;
        IF wr >= n THEN
            wr := 0;
        END_IF;
        IF Count < n THEN
            Count := Count + 1;
        END_IF;
    END_IF;
    Done := TRUE;
END_IF;
checkOld := Check;
END_FUNCTION_BLOCK
