// 多泵均衡轮换
FUNCTION_BLOCK FB_PumpRotate
// 按需要台数自动选泵，最多 8 台，优先启动运行时间短的，优先停止运行时间长的
// - 已运行的泵不会因为运行时间变化而来回切换；不可用的泵立即停止并由备用泵顶上
// - 每次调用最多增加或减少一台，StageEnable 接定时脉冲可错开启动
// - 只给出启停选择，运行反馈和故障判断由电机块完成
VAR_INPUT
    Demand          : INT;                     // 需要运行的台数 0~8
    Available       : ARRAY[1..8] OF BOOL;     // 各泵可用：自动、无故障
    RunHours        : ARRAY[1..8] OF REAL;     // 各泵累计运行时间，单位 h
    StageEnable     : BOOL := TRUE;            // 允许增减台
    Rotate          : BOOL;                    // 强制轮换一台（上升沿），有运行时间更短的备用泵时才执行
END_VAR
VAR_OUTPUT
    Run             : ARRAY[1..8] OF BOOL;     // 各泵启动命令
    Running         : INT;                     // 已选中的台数
    Shortage        : BOOL;                    // 可用台数少于需要台数
END_VAR
VAR
    rotateOld       : BOOL;
END_VAR
VAR_TEMP
    ready           : INT;
    need            : INT;
    least           : INT;
    most            : INT;
    i               : INT;
END_VAR

Running := 0;
ready := 0;
least := 0;
most := 0;
FOR i := 1 TO 8 DO
    IF NOT Available[i] THEN
        Run[i] := FALSE;
    ELSE
        ready := ready + 1;
        IF Run[i] THEN
            Running := Running + 1;
            IF most = 0 THEN
                most := i;
            ELSIF RunHours[i] > RunHours[most] THEN
                most := i;
            END_IF;
        ELSIF least = 0 THEN
            least := i;
        ELSIF RunHours[i] < RunHours[least] THEN
            least := i;
        END_IF;
    END_IF;
END_FOR;

need := Demand;
IF need < 0 THEN
    need := 0;
ELSIF need > 8 THEN
    need := 8;
END_IF;
Shortage := (ready < need);

IF StageEnable AND (Running < need) AND (least > 0) THEN
    Run[least] := TRUE;
    Running := Running + 1;
ELSIF StageEnable AND (Running > need) AND (most > 0) THEN
    Run[most] := FALSE;
    Running := Running - 1;
ELSIF Rotate AND NOT rotateOld AND (least > 0) AND (most > 0) THEN
    // 先停一台并启动备用泵，台数不变
    IF RunHours[least] < RunHours[most] THEN
        Run[most] := FALSE;
        Run[least] := TRUE;
    END_IF;
END_IF;
rotateOld := Rotate;
END_FUNCTION_BLOCK
