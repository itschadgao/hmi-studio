(* Two outputs：2 个动作，计划节拍 1000 ms *)
(* 由 HMI Studio 时序图生成。每个动作：前置条件满足 -> 延时 -> 输出 _Cmd -> 收到 _Done 完成；超时报故障。 *)
FUNCTION_BLOCK FB_TimingFault
VAR_INPUT
    Start : Bool; (* 上升沿开始一个循环 *)
    Reset : Bool; (* 复位故障和全部动作 *)
    Simulate : Bool; (* TRUE 时按计划时长代替到位反馈 *)
    Early_Done : Bool; (* Axis 1 Early 到位 *)
    Late_Done : Bool; (* Axis 2 Late 到位 *)
END_VAR
VAR_OUTPUT
    Busy : Bool; (* 循环进行中 *)
    Done : Bool; (* 本循环全部动作完成 *)
    Fault : Bool; (* 动作超时 *)
    FaultStep : Int; (* 超时的动作序号，0 = 无 *)
    Early_Cmd : Bool; (* Axis 1 Early 进行中 *)
    Late_Cmd : Bool; (* Axis 2 Late 进行中 *)
END_VAR
VAR
    Running : Bool; (* 循环运行 *)
    StartPrev : Bool; (* Start 上一周期 *)
    Started : Array[1..2] of Bool; (* 动作已开始 *)
    Finished : Array[1..2] of Bool; (* 动作已完成 *)
    DelayTimer : Array[1..2] of TON; (* 前置条件满足后的延时 *)
    RunTimer : Array[1..2] of TON; (* 动作计时与超时 *)
END_VAR
VAR_TEMP
    i : Int; (* 循环变量 *)
    AllDone : Bool; (* 全部完成 *)
END_VAR

IF Reset THEN
   Running := FALSE; Fault := FALSE; FaultStep := 0; Done := FALSE;
   FOR i := 1 TO 2 DO Started[i] := FALSE; Finished[i] := FALSE; END_FOR;
ELSIF Start AND NOT StartPrev AND NOT Running AND NOT Fault THEN
   Running := TRUE; Done := FALSE;
   FOR i := 1 TO 2 DO Started[i] := FALSE; Finished[i] := FALSE; END_FOR;
END_IF;
StartPrev := Start;

(* 1 Early Axis 1 Early：循环开始后延时 0 ms，计划 1000 ms，超时 2000 ms *)
DelayTimer[1](IN := Running AND NOT Started[1], PT := T#0MS);
IF DelayTimer[1].Q THEN Started[1] := TRUE; END_IF;
RunTimer[1](IN := Running AND Started[1] AND NOT Finished[1], PT := T#2000MS);
IF Started[1] AND NOT Finished[1] AND (Early_Done OR Simulate AND RunTimer[1].ET >= T#1000MS) THEN Finished[1] := TRUE; END_IF;
IF RunTimer[1].Q AND NOT Fault THEN Fault := TRUE; FaultStep := 1; Running := FALSE; END_IF;
Early_Cmd := Running AND Started[1] AND NOT Finished[1];

(* 2 Late Axis 2 Late：循环开始后延时 0 ms，计划 100 ms，超时 1100 ms *)
DelayTimer[2](IN := Running AND NOT Started[2], PT := T#0MS);
IF DelayTimer[2].Q THEN Started[2] := TRUE; END_IF;
RunTimer[2](IN := Running AND Started[2] AND NOT Finished[2], PT := T#1100MS);
IF Started[2] AND NOT Finished[2] AND (Late_Done OR Simulate AND RunTimer[2].ET >= T#100MS) THEN Finished[2] := TRUE; END_IF;
IF RunTimer[2].Q AND NOT Fault THEN Fault := TRUE; FaultStep := 2; Running := FALSE; END_IF;
Late_Cmd := Running AND Started[2] AND NOT Finished[2];

AllDone := TRUE;
FOR i := 1 TO 2 DO AllDone := AllDone AND Finished[i]; END_FOR;
IF Running AND AllDone THEN Running := FALSE; Done := TRUE; END_IF;
Busy := Running;

END_FUNCTION_BLOCK
