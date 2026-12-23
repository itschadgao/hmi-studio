// 伪随机数
FUNCTION_BLOCK FB_Random
// 产生指定范围内均匀分布的伪随机数，用于仿真测量值、抽检和离线测试
// - 种子相同则序列相同，便于重复测试；不能用于密码和安全用途
VAR_INPUT
    Enable          : BOOL := TRUE;            // 每次调用产生一个新数
    Low             : REAL;                    // 范围下限
    High            : REAL := 1.0;             // 范围上限
    Seed            : DINT := 1;               // 种子 1~2147483646，修改后重新开始
END_VAR
VAR_OUTPUT
    Out             : REAL;                    // 随机数
END_VAR
VAR
    state           : DINT;
    lastSeed        : DINT;
END_VAR

IF (state <= 0) OR (Seed <> lastSeed) THEN
    lastSeed := Seed;
    state := Seed;
    IF (state <= 0) OR (state > 2147483646) THEN
        state := 1;
    END_IF;
    Out := Low;
END_IF;

IF Enable THEN
    // 16807 乘同余法，拆开计算避免 DINT 溢出
    state := 16807 * (state MOD 127773) - 2836 * (state / 127773);
    IF state <= 0 THEN
        state := state + 2147483647;
    END_IF;
    Out := Low + (High - Low) * (DINT_TO_REAL(state) / 2147483647.0);
END_IF;
END_FUNCTION_BLOCK
