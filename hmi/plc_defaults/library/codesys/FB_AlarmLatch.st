// 报警锁存与确认
FUNCTION_BLOCK FB_AlarmLatch
VAR_INPUT
	Cond : BOOL; // 报警条件
	Delay : TIME := T#0S; // 条件持续多久才报警
	Ack : BOOL; // 确认
	Reset : BOOL; // 复位（条件消失且已确认后清除报警）
END_VAR
VAR_OUTPUT
	Present : BOOL; // 条件当前存在（已延时）
	Active : BOOL; // 报警（锁存）
	Unacked : BOOL; // 未确认
END_VAR
VAR
	delayTimer : TON;
	presentEdge : R_TRIG;
END_VAR

delayTimer(IN := Cond, PT := Delay);
Present := delayTimer.Q;

presentEdge(CLK := Present);
IF presentEdge.Q THEN
	Active := TRUE;
	Unacked := TRUE;
END_IF

IF Ack THEN
	Unacked := FALSE;
END_IF
IF Reset AND NOT Present AND NOT Unacked THEN
	Active := FALSE;
END_IF
END_FUNCTION_BLOCK
