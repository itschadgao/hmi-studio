(* BranchAndActions：3 步，4 个转移，初始步 10 *)
(* 由 HMI Studio 步序编辑器生成。 *)
FUNCTION_BLOCK FB_BranchAndActions
VAR_INPUT
    Reset : BOOL; (* 复位：回到初始步，复位全部保持输出 *)
    Hold : BOOL; (* TRUE 时暂停转移 *)
    Go : BOOL; (* Go *)
    Alternate : BOOL; (* Alternate *)
    Back : BOOL; (* Back *)
END_VAR
VAR_OUTPUT
    Step : INT; (* 当前步号 *)
    Fault : BOOL; (* 步超时 *)
    FaultStep : INT; (* 超时的步号，0 = 无 *)
    Active : BOOL; (* Active *)
    Latch : BOOL; (* Latch *)
END_VAR
VAR
    Count : INT; (* Count *)
    PrevStep : INT; (* 上一周期的步号 *)
    Entry : BOOL; (* 本周期刚进入当前步 *)
    StepTime : TIME; (* 当前步已持续时间 *)
    StepTimer : TON; (* 步计时 *)
    Initialized : BOOL; (* 首次运行已初始化 *)
END_VAR
(* 复位与首次运行 *)
IF Reset OR NOT Initialized THEN
   Initialized := TRUE; Step := 10; PrevStep := 0; Fault := FALSE; FaultStep := 0;
   Latch := FALSE;
END_IF;
Entry := Step <> PrevStep;
PrevStep := Step;
StepTimer(IN := NOT Entry, PT := T#24D);
StepTime := StepTimer.ET;

CASE Step OF
   10: (* s1 *)
      IF NOT (Fault OR Hold) THEN
         IF Go THEN
            Step := 20; (* → s2 *)
         ELSIF Alternate THEN
            Step := 30; (* → s3 *)
         END_IF;
      END_IF;
   20: (* s2 *)
      IF Entry THEN
         Latch := TRUE;
         Count := Count + 1;
      END_IF;
      IF NOT (Fault OR Hold) THEN
         IF Back THEN
            Step := 30; (* → s3 *)
         END_IF;
      END_IF;
   30: (* s3 *)
      IF Entry THEN
         Latch := FALSE;
      END_IF;
      IF NOT (Fault OR Hold) THEN
         IF Back THEN
            Step := 10; (* → s1 *)
         END_IF;
      END_IF;
END_CASE;

(* N 动作：所在步活动时为 TRUE *)
Active := Step = 10;

END_FUNCTION_BLOCK
