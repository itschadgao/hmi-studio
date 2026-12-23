// 趋势斜率与到限预测
FUNCTION_BLOCK FB_Trend
// 对最近若干个采样做最小二乘直线拟合，给出变化速度和到达限值的时间
// - 用于液位、温度、轴承温升和滤芯压差的提前预警
// - Sample 用固定间隔的脉冲触发，间隔填入 SampleTime
VAR_INPUT
    Sample          : BOOL;                    // 采样 Value（上升沿）
    Value           : REAL;                    // 测量值
    SampleTime      : REAL := 1.0;             // 采样间隔，单位 s
    WindowSize      : INT := 30;               // 参与拟合的采样数 3~60
    LimitValue      : REAL;                    // 要预测的限值，与测量值单位相同
    Reset           : BOOL;                    // 清空历史
END_VAR
VAR_OUTPUT
    Slope           : REAL;                    // 变化速度，单位为测量值单位每分钟
    Valid           : BOOL;                    // 采样已满窗口，斜率有效
    Approaching     : BOOL;                    // 正在接近限值
    MinutesToLimit  : REAL;                    // 按当前趋势到达限值的时间，单位 min，未接近时为 0
END_VAR
VAR
    buf             : ARRAY[0..59] OF REAL;
    wr              : INT;
    stored          : INT;
    lastWin         : INT;
    sampleOld       : BOOL;
END_VAR
VAR_TEMP
    n               : INT;
    i               : INT;
    rd              : INT;
    meanX           : REAL;
    meanY           : REAL;
    dx              : REAL;
    sumXY           : REAL;
    sumXX           : REAL;
    fitted          : REAL;
END_VAR

n := WindowSize;
IF n < 3 THEN
    n := 3;
ELSIF n > 60 THEN
    n := 60;
END_IF;

IF Reset OR (n <> lastWin) THEN
    wr := 0;
    stored := 0;
    lastWin := n;
    Slope := 0.0;
    Valid := FALSE;
    Approaching := FALSE;
    MinutesToLimit := 0.0;
END_IF;

IF Sample AND NOT sampleOld AND NOT Reset THEN
    buf[wr] := Value;
    wr := wr + 1;
    IF wr >= n THEN
        wr := 0;
    END_IF;
    IF stored < n THEN
        stored := stored + 1;
    END_IF;

    Valid := (stored >= n) AND (SampleTime > 0.0);
    Approaching := FALSE;
    MinutesToLimit := 0.0;
    IF Valid THEN
        meanY := 0.0;
        FOR i := 0 TO n - 1 DO
            meanY := meanY + buf[i];
        END_FOR;
        meanY := meanY / INT_TO_REAL(n);
        meanX := INT_TO_REAL(n - 1) * 0.5;

        // 窗口已满时 wr 指向最早的采样
        sumXY := 0.0;
        sumXX := 0.0;
        rd := wr;
        FOR i := 0 TO n - 1 DO
            dx := INT_TO_REAL(i) - meanX;
            sumXY := sumXY + dx * (buf[rd] - meanY);
            sumXX := sumXX + dx * dx;
            rd := rd + 1;
            IF rd >= n THEN
                rd := 0;
            END_IF;
        END_FOR;
        Slope := sumXY / sumXX / SampleTime * 60.0;

        fitted := meanY + sumXY / sumXX * meanX;
        IF ((Slope > 0.0) AND (LimitValue > fitted)) OR ((Slope < 0.0) AND (LimitValue < fitted)) THEN
            Approaching := TRUE;
            MinutesToLimit := (LimitValue - fitted) / Slope;
        END_IF;
    ELSE
        Slope := 0.0;
    END_IF;
END_IF;
sampleOld := Sample;
END_FUNCTION_BLOCK
