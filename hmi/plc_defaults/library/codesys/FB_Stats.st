// 质量统计与 CPK
FUNCTION_BLOCK FB_Stats
// 逐件累计平均值、标准差、极值和过程能力，用于称重、尺寸和扭矩的在线统计
// - 使用递推算法，不保存每件数据；标准差为样本标准差
// - 超出上下限的数据同样参与统计
VAR_INPUT
    Sample          : BOOL;                    // 记入 Value（上升沿）
    Value           : REAL;                    // 测量值
    LowerLimit      : REAL;                    // 规格下限，与测量值单位相同
    UpperLimit      : REAL;                    // 规格上限，大于下限时才计算 CPK
    Reset           : BOOL;                    // 清零，换批时使用
END_VAR
VAR_OUTPUT
    Count           : DINT;                    // 样本数
    NgCount         : DINT;                    // 超出规格的个数，上限不大于下限时不计
    Mean            : REAL;                    // 平均值
    StdDev          : REAL;                    // 样本标准差
    Smallest        : REAL;                    // 最小值
    Largest         : REAL;                    // 最大值
    Cpk             : REAL;                    // 过程能力指数，CpkValid 为 1 时有效
    CpkValid        : BOOL;                    // 样本不少于 2 个、标准差大于 0 且规格有效
END_VAR
VAR
    sumSq           : REAL;
    sampleOld       : BOOL;
END_VAR
VAR_TEMP
    diff            : REAL;
    upper           : REAL;
    lower           : REAL;
END_VAR

IF Reset THEN
    Count := 0;
    NgCount := 0;
    Mean := 0.0;
    Smallest := 0.0;
    Largest := 0.0;
    sumSq := 0.0;
ELSIF Sample AND NOT sampleOld THEN
    Count := Count + 1;
    IF Count = 1 THEN
        Mean := Value;
        Smallest := Value;
        Largest := Value;
        sumSq := 0.0;
    ELSE
        diff := Value - Mean;
        Mean := Mean + diff / DINT_TO_REAL(Count);
        sumSq := sumSq + diff * (Value - Mean);
        IF Value < Smallest THEN
            Smallest := Value;
        END_IF;
        IF Value > Largest THEN
            Largest := Value;
        END_IF;
    END_IF;
    IF (UpperLimit > LowerLimit) AND ((Value < LowerLimit) OR (Value > UpperLimit)) THEN
        NgCount := NgCount + 1;
    END_IF;
END_IF;
sampleOld := Sample;

IF (Count >= 2) AND (sumSq > 0.0) THEN
    StdDev := SQRT(sumSq / DINT_TO_REAL(Count - 1));
ELSE
    StdDev := 0.0;
END_IF;

CpkValid := (StdDev > 0.0) AND (UpperLimit > LowerLimit);
IF CpkValid THEN
    upper := (UpperLimit - Mean) / (3.0 * StdDev);
    lower := (Mean - LowerLimit) / (3.0 * StdDev);
    IF upper < lower THEN
        Cpk := upper;
    ELSE
        Cpk := lower;
    END_IF;
ELSE
    Cpk := 0.0;
END_IF;
END_FUNCTION_BLOCK
