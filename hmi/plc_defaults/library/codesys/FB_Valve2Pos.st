// 带限位的开关阀
FUNCTION_BLOCK FB_Valve2Pos
VAR_INPUT
	AutoMode : BOOL; // 1=自动，0=手动
	AutoOpen : BOOL; // 自动开阀命令
	ManOpen : BOOL; // 手动开阀（上升沿）
	ManClose : BOOL; // 手动关阀（上升沿）
	OpenLs : BOOL; // 开到位
	ClosedLs : BOOL; // 关到位
	Reset : BOOL; // 故障复位
	TravelTime : TIME := T#10S; // 允许的动作时间
END_VAR
VAR_OUTPUT
	OpenCmd : BOOL; // 开阀输出，故障时关阀
	Opened : BOOL; // 已开到位
	Closed : BOOL; // 已关到位
	Fault : BOOL; // 动作超时或限位冲突（锁存）
END_VAR
VAR
	manOpen : BOOL; // 手动开阀保持
	openEdge : R_TRIG;
	closeEdge : R_TRIG;
	travelTimer : TON; // 动作超时
END_VAR

openEdge(CLK := ManOpen);
closeEdge(CLK := ManClose);
IF closeEdge.Q OR AutoMode THEN
	manOpen := FALSE;
ELSIF openEdge.Q THEN
	manOpen := TRUE;
END_IF

// 命令方向上的限位在规定时间内没有到达即为故障
travelTimer(IN := (OpenCmd AND NOT OpenLs) OR (NOT OpenCmd AND NOT ClosedLs), PT := TravelTime);
IF travelTimer.Q OR (OpenLs AND ClosedLs) THEN
	Fault := TRUE;
ELSIF Reset THEN
	Fault := FALSE;
END_IF

OpenCmd := NOT Fault AND ((AutoMode AND AutoOpen) OR (NOT AutoMode AND manOpen));
Opened := OpenLs AND NOT ClosedLs;
Closed := ClosedLs AND NOT OpenLs;
END_FUNCTION_BLOCK
