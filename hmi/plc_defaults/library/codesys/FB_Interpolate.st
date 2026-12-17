// 查表线性插值
FUNCTION_BLOCK FB_Interpolate
// 查表线性插值（折线函数，最多 20 个点）
// - 典型用途：非线性传感器校正、罐体液位 -> 容积、阀门特性曲线
// - XTable 必须严格递增；X 超出表范围时输出端点值并置 OutOfRange
VAR_INPUT
    X               : REAL;                  // 输入
    XTable          : ARRAY[1..20] OF REAL;  // X 坐标（严格递增）
    YTable          : ARRAY[1..20] OF REAL;  // 对应 Y 坐标
    Points          : INT := 2;              // 有效点数 2~20
END_VAR
VAR_OUTPUT
    Y               : REAL;                  // 插值结果
    OutOfRange      : BOOL;                  // X 超出表范围（已按端点输出）
    ParamError      : BOOL;                  // 点数不在 2~20 或 XTable 不是严格递增
END_VAR
VAR_TEMP
    i               : INT;
    k               : INT;
    n               : INT;
END_VAR

n := Points;
ParamError := (n < 2) OR (n > 20);
IF NOT ParamError THEN
    FOR i := 2 TO n DO
        IF XTable[i] <= XTable[i - 1] THEN
            ParamError := TRUE;
        END_IF;
    END_FOR;
END_IF;

OutOfRange := FALSE;
IF ParamError THEN
    Y := 0.0;
ELSIF X <= XTable[1] THEN
    Y := YTable[1];
    OutOfRange := (X < XTable[1]);
ELSIF X >= XTable[n] THEN
    Y := YTable[n];
    OutOfRange := (X > XTable[n]);
ELSE
    // 找到第一个 XTable[k] >= X 的点
    k := n;
    FOR i := n TO 2 BY -1 DO
        IF X <= XTable[i] THEN
            k := i;
        END_IF;
    END_FOR;
    Y := YTable[k - 1] + (X - XTable[k - 1]) * (YTable[k] - YTable[k - 1]) / (XTable[k] - XTable[k - 1]);
END_IF;
END_FUNCTION_BLOCK
