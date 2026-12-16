// 流量累计
FUNCTION_BLOCK FB_Totalizer
VAR_INPUT
	Flow : REAL; // 瞬时流量（每小时）
	Enable : BOOL; // 允许累计
	Reset : BOOL; // 清零
	CycleTime : TIME := T#100MS; // 调用周期，须与所在任务周期一致
END_VAR
VAR_OUTPUT
	Total : LREAL; // 累计量
END_VAR
VAR
	sum : LREAL;
END_VAR

// 放在固定周期的任务中调用
IF Reset THEN
	sum := 0.0;
ELSIF Enable AND Flow > 0.0 THEN
	sum := sum + REAL_TO_LREAL(Flow) * UDINT_TO_LREAL(TIME_TO_UDINT(CycleTime)) / 3600000.0;
END_IF
Total := sum;
END_FUNCTION_BLOCK
