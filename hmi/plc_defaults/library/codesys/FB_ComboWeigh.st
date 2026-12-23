// 组合称重选斗
FUNCTION_BLOCK FB_ComboWeigh
// 从最多 10 个料斗中选出总重不低于目标且最接近目标的组合，用于多头组合秤
// - 逐一比较全部组合，10 个斗共 1023 种，分多个周期完成，避免扫描时间过长
// - 启动时锁存各斗重量；重量为 0 或负数的斗不参与
VAR_INPUT
    Execute         : BOOL;                    // 开始计算（上升沿）
    Weights         : ARRAY[0..9] OF REAL;     // 各斗重量
    Hoppers         : INT := 10;               // 料斗数 1~10
    Target          : REAL;                    // 目标重量，与斗重单位相同
    MaxOver         : REAL;                    // 允许超重，0 表示不限制
    StepsPerCall    : INT := 64;               // 每个周期比较的组合数 1~1023
    Reset           : BOOL;                    // 停止计算并清除结果
END_VAR
VAR_OUTPUT
    Busy            : BOOL;                    // 计算中
    Done            : BOOL;                    // 计算完成，保持到下次启动或复位
    Found           : BOOL;                    // 找到合格组合
    TotalWeight     : REAL;                    // 选中组合的总重
    Selected        : ARRAY[0..9] OF BOOL;     // 选中的料斗
END_VAR
VAR
    w               : ARRAY[0..9] OF REAL;
    goal            : REAL;
    over            : REAL;
    combo           : INT;
    lastCombo       : INT;
    bestCombo       : INT;
    bestSum         : REAL;
    used            : INT;
    executeOld      : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
    k               : INT;
    bits            : INT;
    sum             : REAL;
    usable          : BOOL;
END_VAR

IF Reset THEN
    Busy := FALSE;
    Done := FALSE;
    Found := FALSE;
    TotalWeight := 0.0;
    FOR i := 0 TO 9 DO
        Selected[i] := FALSE;
    END_FOR;
ELSIF Execute AND NOT executeOld THEN
    used := Hoppers;
    IF used < 1 THEN
        used := 1;
    ELSIF used > 10 THEN
        used := 10;
    END_IF;
    lastCombo := 1;
    FOR i := 0 TO 9 DO
        w[i] := Weights[i];
        Selected[i] := FALSE;
        IF i < used THEN
            lastCombo := lastCombo * 2;
        END_IF;
    END_FOR;
    lastCombo := lastCombo - 1;
    goal := Target;
    over := MaxOver;
    combo := 1;
    bestCombo := 0;
    bestSum := 0.0;
    TotalWeight := 0.0;
    Found := FALSE;
    Done := FALSE;
    Busy := TRUE;
END_IF;
executeOld := Execute;

IF Busy THEN
    n := StepsPerCall;
    IF n < 1 THEN
        n := 1;
    ELSIF n > 1023 THEN
        n := 1023;
    END_IF;
    FOR k := 1 TO n DO
        // combo 的每个二进制位代表一个料斗是否选中
        bits := combo;
        sum := 0.0;
        usable := TRUE;
        FOR i := 0 TO used - 1 DO
            IF (bits MOD 2) = 1 THEN
                sum := sum + w[i];
                IF w[i] <= 0.0 THEN
                    usable := FALSE;
                END_IF;
            END_IF;
            bits := bits / 2;
        END_FOR;
        IF usable AND (sum >= goal) AND ((over <= 0.0) OR (sum <= goal + over)) THEN
            IF (bestCombo = 0) OR (sum < bestSum) THEN
                bestCombo := combo;
                bestSum := sum;
            END_IF;
        END_IF;
        combo := combo + 1;
        IF combo > lastCombo THEN
            Busy := FALSE;
            Done := TRUE;
            EXIT;
        END_IF;
    END_FOR;

    IF Done THEN
        Found := (bestCombo > 0);
        TotalWeight := bestSum;
        bits := bestCombo;
        FOR i := 0 TO 9 DO
            Selected[i] := ((bits MOD 2) = 1);
            bits := bits / 2;
        END_FOR;
    END_IF;
END_IF;
END_FUNCTION_BLOCK
