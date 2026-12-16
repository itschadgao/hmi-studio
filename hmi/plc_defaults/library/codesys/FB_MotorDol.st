// 直接启动电机
FUNCTION_BLOCK FB_MotorDol
VAR_INPUT
	AutoMode : BOOL; // 1=自动，0=手动
	AutoCmd : BOOL; // 自动运行命令
	ManStart : BOOL; // 手动启动（上升沿）
	ManStop : BOOL; // 手动停止
	RunFb : BOOL; // 接触器运行反馈
	Trip : BOOL; // 热继或断路器跳闸，1=故障
	Reset : BOOL; // 故障复位
END_VAR
VAR_OUTPUT
	RunCmd : BOOL; // 输出到接触器
	Fault : BOOL; // 综合故障（锁存）
END_VAR
VAR_IN_OUT
	Data : UDT_Motor; // 电机配置与状态
END_VAR
VAR
	manLatch : BOOL; // 手动运行保持
	startEdge : R_TRIG; // 手动启动上升沿
	runEdge : R_TRIG; // 启动计数上升沿
	fbTimer : TON; // 运行反馈超时
END_VAR

// 手动启停：启动上升沿置位，停止、切到自动或故障时复位
startEdge(CLK := ManStart);
IF ManStop OR AutoMode OR Fault THEN
	manLatch := FALSE;
ELSIF startEdge.Q THEN
	manLatch := TRUE;
END_IF

// 运行反馈监视：有输出但超时没有反馈
fbTimer(IN := RunCmd AND NOT RunFb, PT := Data.FbTimeout);

// 故障锁存，复位清除
IF Trip OR fbTimer.Q THEN
	Fault := TRUE;
ELSIF Reset THEN
	Fault := FALSE;
END_IF

RunCmd := NOT Fault AND ((AutoMode AND AutoCmd) OR (NOT AutoMode AND manLatch));

runEdge(CLK := RunCmd);
IF runEdge.Q THEN
	Data.Starts := Data.Starts + 1;
END_IF
Data.Auto := AutoMode;
Data.Running := RunFb;
Data.Fault := Fault;
END_FUNCTION_BLOCK
