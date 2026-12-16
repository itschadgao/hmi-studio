(* 灌装工位：7 步，8 个转移，初始步 10 *)
(* 由 HMI Studio 步序编辑器生成。 *)
FUNCTION_BLOCK FB_Filling
VAR_INPUT
    Reset : BOOL; (* 复位：回到初始步，复位全部保持输出 *)
    Hold : BOOL; (* TRUE 时暂停转移 *)
    Start : BOOL; (* 自动运行 *)
    BottleIn : BOOL; (* 瓶到位 *)
    BottleOK : BOOL; (* 瓶检合格 *)
    ClampClosed : BOOL; (* 夹紧到位 *)
    HeadDown : BOOL; (* 灌装头下限 *)
    HeadUp : BOOL; (* 灌装头上限 *)
    LevelOK : BOOL; (* 液位到达 *)
END_VAR
VAR_OUTPUT
    Step : INT; (* 当前步号 *)
    Fault : BOOL; (* 步超时 *)
    FaultStep : INT; (* 超时的步号，0 = 无 *)
    Clamp : BOOL; (* 夹紧阀 *)
    HeadLower : BOOL; (* 灌装头下降 *)
    FillValve : BOOL; (* 灌装阀 *)
    RejectPush : BOOL; (* 剔除气缸 *)
    Running : BOOL; (* 灌装中 *)
    Count : DINT; (* 灌装计数 *)
END_VAR
VAR
    PrevStep : INT; (* 上一周期的步号 *)
    Entry : BOOL; (* 本周期刚进入当前步 *)
    StepTime : TIME; (* 当前步已持续时间 *)
    StepTimer : TON; (* 步计时 *)
    Initialized : BOOL; (* 首次运行已初始化 *)
END_VAR
(* 复位与首次运行 *)
IF Reset OR NOT Initialized THEN
   Initialized := TRUE; Step := 10; PrevStep := 0; Fault := FALSE; FaultStep := 0;
   Clamp := FALSE;
END_IF;
Entry := Step <> PrevStep;
PrevStep := Step;
StepTimer(IN := NOT Entry, PT := T#24D);
StepTime := StepTimer.ET;

CASE Step OF
   10: (* 等待来瓶 *)
      IF NOT (Fault OR Hold) THEN
         IF Start AND BottleIn AND BottleOK THEN
            Step := 20; (* → 夹紧 *)
         ELSIF Start AND BottleIn AND NOT BottleOK THEN
            Step := 90; (* → 剔除：不合格 *)
         END_IF;
      END_IF;
   20: (* 夹紧 *)
      IF Entry THEN
         Clamp := TRUE;
      END_IF;
      IF NOT (Fault OR Hold) THEN
         IF ClampClosed THEN
            Step := 30; (* → 下降 *)
         END_IF;
      END_IF;
      IF StepTime >= T#3000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 20; END_IF;
   30: (* 下降 *)
      IF NOT (Fault OR Hold) THEN
         IF HeadDown THEN
            Step := 40; (* → 灌装 *)
         END_IF;
      END_IF;
      IF StepTime >= T#3000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 30; END_IF;
   40: (* 灌装 *)
      IF NOT (Fault OR Hold) THEN
         IF LevelOK THEN
            Step := 50; (* → 上升 *)
         END_IF;
      END_IF;
      IF StepTime >= T#15000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 40; END_IF;
   50: (* 上升 *)
      IF NOT (Fault OR Hold) THEN
         IF HeadUp THEN
            Step := 60; (* → 松开计数 *)
         END_IF;
      END_IF;
      IF StepTime >= T#3000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 50; END_IF;
   60: (* 松开计数 *)
      IF Entry THEN
         Clamp := FALSE;
         Count := Count + 1;
      END_IF;
      IF NOT (Fault OR Hold) THEN
         IF NOT ClampClosed AND StepTime >= T#300MS THEN
            Step := 10; (* → 等待来瓶 *)
         END_IF;
      END_IF;
      IF StepTime >= T#2000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 60; END_IF;
   90: (* 剔除：瓶检不合格 *)
      IF NOT (Fault OR Hold) THEN
         IF StepTime >= T#800MS AND NOT BottleIn THEN
            Step := 10; (* → 等待来瓶 *)
         END_IF;
      END_IF;
      IF StepTime >= T#2000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 90; END_IF;
END_CASE;

(* N 动作：所在步活动时为 TRUE *)
Running := Step = 20 OR Step = 30 OR Step = 40 OR Step = 50 OR Step = 60;
HeadLower := Step = 30 OR Step = 40;
FillValve := Step = 40;
RejectPush := Step = 90;

END_FUNCTION_BLOCK
