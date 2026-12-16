(* Timeout：2 步，1 个转移，初始步 10 *)
(* 由 HMI Studio 步序编辑器生成。 *)
FUNCTION_BLOCK FB_Timeout
VAR_INPUT
    Reset : BOOL; (* 复位：回到初始步，复位全部保持输出 *)
    Hold : BOOL; (* TRUE 时暂停转移 *)
    Go : BOOL; (* Go *)
END_VAR
VAR_OUTPUT
    Step : INT; (* 当前步号 *)
    Fault : BOOL; (* 步超时 *)
    FaultStep : INT; (* 超时的步号，0 = 无 *)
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
   10: (* s1 *)
      IF NOT (Fault OR Hold) THEN
         IF Go THEN
            Step := 20; (* → s2 *)
         END_IF;
      END_IF;
      IF StepTime >= T#200MS AND NOT Fault THEN Fault := TRUE; FaultStep := 10; END_IF;
   20: (* s2 *)
END_CASE;

END_FUNCTION_BLOCK
