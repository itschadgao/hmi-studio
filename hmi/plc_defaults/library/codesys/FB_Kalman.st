// 一维卡尔曼滤波
FUNCTION_BLOCK FB_Kalman
// 一维卡尔曼滤波，比一阶滤波更快收敛，适合噪声大、变化慢的称重、液位和测距
// - 每次调用计算一次，须在固定周期任务中调用
// - 只看 ProcessNoise 与 MeasureNoise 的比值：比值越小越平滑，滞后越大
VAR_INPUT
    Value           : REAL;                    // 测量值
    ProcessNoise    : REAL := 0.01;            // 过程噪声方差，真实值每次采样的变化程度
    MeasureNoise    : REAL := 1.0;             // 测量噪声方差，传感器的抖动程度
    Reset           : BOOL;                    // 重新开始，输出等于输入
END_VAR
VAR_OUTPUT
    Out             : REAL;                    // 滤波后的值
    Gain            : REAL;                    // 当前增益 0~1，稳定后基本不变
END_VAR
VAR
    errVar          : REAL;
    started         : BOOL;
END_VAR
VAR_TEMP
    noiseQ          : REAL;
    noiseR          : REAL;
END_VAR

noiseQ := ProcessNoise;
IF noiseQ < 0.0 THEN
    noiseQ := 0.0;
END_IF;
noiseR := MeasureNoise;
IF noiseR < 0.0 THEN
    noiseR := 0.0;
END_IF;

IF Reset OR NOT started THEN
    Out := Value;
    errVar := noiseR;
    Gain := 1.0;
    started := TRUE;
ELSE
    errVar := errVar + noiseQ;
    IF errVar + noiseR > 0.0 THEN
        Gain := errVar / (errVar + noiseR);
    ELSE
        Gain := 1.0;
    END_IF;
    Out := Out + Gain * (Value - Out);
    errVar := (1.0 - Gain) * errVar;
END_IF;
END_FUNCTION_BLOCK
