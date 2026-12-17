// 位置式 PID 控制器
FUNCTION_BLOCK FB_PID
// 位置式 PID 控制器
// - 微分先行：只对 PV 求微分，设定值阶跃不会产生微分冲击；带一阶微分滤波
// - 条件积分抗饱和：输出已到限位且偏差仍在推向限位时停止积分
// - 手动/自动无扰切换：手动时反算积分项，切回自动输出不跳变
// - 偏差死区、正/反作用、积分为 0 时自动变为 P/PD 控制
// 译注：ReverseAct 的含义以参数注释为准，部分厂家把“PV 升高时输出增大”称为正作用
// 译注：Ti = 0 时保留已有积分项；手动切回自动后会留下固定偏置，用 Reset 清除
// 调用要求：放在固定周期任务中（TIA: 循环中断 OB30~OB38；CODESYS: 周期任务），
// CycleTime 必须等于该任务的周期。
VAR_INPUT
    Enable          : BOOL;                  // 使能；FALSE 时输出 0 并清除内部状态
    Reset           : BOOL;                  // 复位积分项和微分项
    Setpoint        : REAL;                  // 设定值 SP
    PV              : REAL;                  // 过程值 PV
    Kp              : REAL := 1.0;           // 比例增益
    Ti              : TIME := T#10S;         // 积分时间；T#0S = 关闭积分
    Td              : TIME := T#0S;          // 微分时间；T#0S = 关闭微分
    DFilterN        : REAL := 10.0;          // 微分滤波系数 N，滤波时间 = Td / N；0 = 不滤波
    Deadband        : REAL := 0.0;           // 偏差死区（绝对值），|SP-PV| <= 死区 时偏差按 0 处理
    OutMin          : REAL := 0.0;           // 输出下限
    OutMax          : REAL := 100.0;         // 输出上限
    ReverseAct      : BOOL;                  // TRUE = 反作用（PV 升高时输出增大，如制冷）
    Manual          : BOOL;                  // TRUE = 手动
    ManualValue     : REAL;                  // 手动输出值
    CycleTime       : TIME := T#100MS;       // 调用周期
END_VAR
VAR_OUTPUT
    Out             : REAL;                  // 控制输出
    Error           : REAL;                  // 参与运算的偏差（已含正反作用和死区）
    P_Part          : REAL;                  // 比例分量
    I_Part          : REAL;                  // 积分分量
    D_Part          : REAL;                  // 微分分量
    AtHigh          : BOOL;                  // 输出处于上限
    AtLow           : BOOL;                  // 输出处于下限
    ParamError      : BOOL;                  // 参数错误：OutMin >= OutMax 或 CycleTime <= 0
END_VAR
VAR
    iSum            : REAL;
    dState          : REAL;
    prevPV          : REAL;
    initDone        : BOOL;
END_VAR
VAR_TEMP
    dtS             : REAL;
    tiS             : REAL;
    tdS             : REAL;
    tf              : REAL;
    e               : REAL;
    dirSign         : REAL;
    iNew            : REAL;
    u               : REAL;
END_VAR

dtS  := DINT_TO_REAL(TIME_TO_DINT(CycleTime)) * 0.001;
tiS := DINT_TO_REAL(TIME_TO_DINT(Ti)) * 0.001;
tdS := DINT_TO_REAL(TIME_TO_DINT(Td)) * 0.001;
ParamError := (OutMin >= OutMax) OR (dtS <= 0.0);

IF (NOT Enable) OR ParamError THEN
    Out    := 0.0;
    Error  := 0.0;
    P_Part := 0.0;
    I_Part := 0.0;
    D_Part := 0.0;
    AtHigh := FALSE;
    AtLow  := FALSE;
    iSum   := 0.0;
    dState := 0.0;
    prevPV := PV;
    initDone := FALSE;
ELSE
    IF (NOT initDone) OR Reset THEN
        iSum   := 0.0;
        dState := 0.0;
        prevPV := PV;
        initDone := TRUE;
    END_IF;

    IF ReverseAct THEN
        dirSign := -1.0;
    ELSE
        dirSign := 1.0;
    END_IF;

    // 偏差与死区
    e := dirSign * (Setpoint - PV);
    IF ABS(e) <= Deadband THEN
        e := 0.0;
    END_IF;
    Error  := e;
    P_Part := Kp * e;

    // 微分先行 + 一阶滤波：D(k) = (Tf*D(k-1) - s*Kp*Td*(PV(k)-PV(k-1))) / (Tf + dtS)
    IF tdS > 0.0 THEN
        IF DFilterN > 0.0 THEN
            tf := tdS / DFilterN;
        ELSE
            tf := 0.0;
        END_IF;
        dState := (tf * dState - dirSign * Kp * tdS * (PV - prevPV)) / (tf + dtS);
    ELSE
        dState := 0.0;
    END_IF;
    D_Part := dState;
    prevPV := PV;

    IF Manual THEN
        u := ManualValue;
        IF u > OutMax THEN
            u := OutMax;
        ELSIF u < OutMin THEN
            u := OutMin;
        END_IF;
        // 反算积分项，实现手动 -> 自动无扰切换
        iSum := u - P_Part - D_Part;
    ELSE
        IF tiS > 0.0 THEN
            iNew := iSum + Kp * dtS / tiS * e;
            u := P_Part + iNew + D_Part;
            // 条件积分抗饱和
            IF NOT (((u > OutMax) AND (e > 0.0)) OR ((u < OutMin) AND (e < 0.0))) THEN
                iSum := iNew;
            END_IF;
        END_IF;
        u := P_Part + iSum + D_Part;
    END_IF;

    AtHigh := FALSE;
    AtLow  := FALSE;
    IF u >= OutMax THEN
        u := OutMax;
        AtHigh := TRUE;
    ELSIF u <= OutMin THEN
        u := OutMin;
        AtLow := TRUE;
    END_IF;
    I_Part := iSum;
    Out := u;
END_IF;
END_FUNCTION_BLOCK
