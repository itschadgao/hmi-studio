// 四级限值报警
FUNCTION_BLOCK FB_LimitAlarm
// 四级限值报警 HH / H / L / LL
// - 带回差：报警出现后，需回到 限值 -/+ 回差 以内才消除，避免临界抖动
// - 带延时：越限持续 Delay 时间才报警（消除瞬时波动），恢复立即消除
// - 每一级可单独启用
VAR_INPUT
    Enable          : BOOL := TRUE;          // 报警功能使能
    Value           : REAL;                  // 被监视的值
    HH_Limit        : REAL := 90.0;          // HH 高上限
    H_Limit         : REAL := 80.0;          // H 上限
    L_Limit         : REAL := 20.0;          // L 下限
    LL_Limit        : REAL := 10.0;          // LL 低下限
    Hysteresis      : REAL := 1.0;           // 回差（绝对值）
    Delay           : TIME := T#2S;          // 报警延时
    EnHH            : BOOL := TRUE;          // 启用 HH 报警
    EnH             : BOOL := TRUE;          // 启用 H 报警
    EnL             : BOOL := TRUE;          // 启用 L 报警
    EnLL            : BOOL := TRUE;          // 启用 LL 报警
END_VAR
VAR_OUTPUT
    HH_Alarm        : BOOL;                  // HH 报警
    H_Alarm         : BOOL;                  // H 报警
    L_Alarm         : BOOL;                  // L 报警
    LL_Alarm        : BOOL;                  // LL 报警
    AnyAlarm        : BOOL;                  // 任一报警（HH/H/L/LL）
END_VAR
VAR
    condHH          : BOOL;
    condH           : BOOL;
    condL           : BOOL;
    condLL          : BOOL;
    tonHH           : TON;
    tonH            : TON;
    tonL            : TON;
    tonLL           : TON;
END_VAR

condHH := Enable AND EnHH AND ((Value > HH_Limit) OR (condHH AND (Value > HH_Limit - Hysteresis)));
condH  := Enable AND EnH  AND ((Value > H_Limit)  OR (condH  AND (Value > H_Limit  - Hysteresis)));
condL  := Enable AND EnL  AND ((Value < L_Limit)  OR (condL  AND (Value < L_Limit  + Hysteresis)));
condLL := Enable AND EnLL AND ((Value < LL_Limit) OR (condLL AND (Value < LL_Limit + Hysteresis)));

tonHH(IN := condHH, PT := Delay);
tonH(IN := condH, PT := Delay);
tonL(IN := condL, PT := Delay);
tonLL(IN := condLL, PT := Delay);

HH_Alarm := tonHH.Q;
H_Alarm  := tonH.Q;
L_Alarm  := tonL.Q;
LL_Alarm := tonLL.Q;
AnyAlarm := HH_Alarm OR H_Alarm OR L_Alarm OR LL_Alarm;
END_FUNCTION_BLOCK
