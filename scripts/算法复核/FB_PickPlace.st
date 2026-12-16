(* 取放工站（虚拟调试示例）：10 步，10 个转移，初始步 10 *)
(* 由 HMI Studio 步序编辑器生成。 *)
FUNCTION_BLOCK FB_PickPlace
VAR_INPUT
    Reset : BOOL; (* 复位：回到初始步，复位全部保持输出 *)
    Hold : BOOL; (* TRUE 时暂停转移 *)
    X_FeedAtPick : BOOL; (* 到料光电 *)
    X_XExt : BOOL; (* 水平缸伸出到位 *)
    X_XRet : BOOL; (* 水平缸缩回到位 *)
    X_ZExt : BOOL; (* 垂直缸下降到位 *)
    X_ZRet : BOOL; (* 垂直缸上升到位 *)
    X_GripClosed : BOOL; (* 夹紧到位 *)
    X_GripOpen : BOOL; (* 夹爪张开 *)
    X_Holding : BOOL; (* 夹爪有料 *)
END_VAR
VAR_OUTPUT
    Step : INT; (* 当前步号 *)
    Fault : BOOL; (* 步超时 *)
    FaultStep : INT; (* 超时的步号，0 = 无 *)
    Y_FeedRun : BOOL; (* 进料输送 *)
    Y_XExt : BOOL; (* 水平缸伸出 *)
    Y_ZExt : BOOL; (* 垂直缸下降 *)
    Y_Grip : BOOL; (* 夹紧 *)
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
END_IF;
Entry := Step <> PrevStep;
PrevStep := Step;
StepTimer(IN := NOT Entry, PT := T#24D);
StepTime := StepTimer.ET;

CASE Step OF
   10: (* 等候来料 *)
      IF NOT (Fault OR Hold) THEN
         IF X_FeedAtPick THEN
            Step := 20; (* → 下降取料 *)
         ELSIF StepTime >= T#3500MS THEN
            Step := 900; (* → 来料超时报警 *)
         END_IF;
      END_IF;
   20: (* 下降取料 *)
      IF NOT (Fault OR Hold) THEN
         IF X_ZExt THEN
            Step := 30; (* → 夹紧工件 *)
         END_IF;
      END_IF;
      IF StepTime >= T#900MS AND NOT Fault THEN Fault := TRUE; FaultStep := 20; END_IF;
   30: (* 夹紧工件 *)
      IF NOT (Fault OR Hold) THEN
         IF X_GripClosed AND X_Holding THEN
            Step := 40; (* → 抬升工件 *)
         END_IF;
      END_IF;
      IF StepTime >= T#750MS AND NOT Fault THEN Fault := TRUE; FaultStep := 30; END_IF;
   40: (* 抬升工件 *)
      IF NOT (Fault OR Hold) THEN
         IF X_ZRet THEN
            Step := 50; (* → 横移到出料位 *)
         END_IF;
      END_IF;
      IF StepTime >= T#850MS AND NOT Fault THEN Fault := TRUE; FaultStep := 40; END_IF;
   50: (* 横移到出料位 *)
      IF NOT (Fault OR Hold) THEN
         IF X_XExt THEN
            Step := 60; (* → 下降放料 *)
         END_IF;
      END_IF;
      IF StepTime >= T#1000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 50; END_IF;
   60: (* 下降放料 *)
      IF NOT (Fault OR Hold) THEN
         IF X_ZExt THEN
            Step := 70; (* → 张开放料 *)
         END_IF;
      END_IF;
      IF StepTime >= T#900MS AND NOT Fault THEN Fault := TRUE; FaultStep := 60; END_IF;
   70: (* 张开放料 *)
      IF NOT (Fault OR Hold) THEN
         IF X_GripOpen THEN
            Step := 80; (* → 抬升夹爪 *)
         END_IF;
      END_IF;
      IF StepTime >= T#700MS AND NOT Fault THEN Fault := TRUE; FaultStep := 70; END_IF;
   80: (* 抬升夹爪 *)
      IF NOT (Fault OR Hold) THEN
         IF X_ZRet THEN
            Step := 90; (* → 横移复位 *)
         END_IF;
      END_IF;
      IF StepTime >= T#850MS AND NOT Fault THEN Fault := TRUE; FaultStep := 80; END_IF;
   90: (* 横移复位 *)
      IF NOT (Fault OR Hold) THEN
         IF X_XRet THEN
            Step := 10; (* → 等候来料 *)
         END_IF;
      END_IF;
      IF StepTime >= T#1000MS AND NOT Fault THEN Fault := TRUE; FaultStep := 90; END_IF;
   900: (* 来料超时报警 *)
END_CASE;

(* N 动作：所在步活动时为 TRUE *)
Y_FeedRun := Step = 10;
Y_ZExt := Step = 20 OR Step = 30 OR Step = 60 OR Step = 70;
Y_Grip := Step = 30 OR Step = 40 OR Step = 50 OR Step = 60;
Y_XExt := Step = 50 OR Step = 60 OR Step = 70 OR Step = 80;

END_FUNCTION_BLOCK
