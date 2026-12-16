TYPE UDT_Motor :
STRUCT
	FbTimeout : TIME := T#3S; // 运行反馈超时
	Auto : BOOL; // 自动模式
	Running : BOOL; // 运行中（来自反馈）
	Fault : BOOL; // 故障
	Starts : DINT; // 累计启动次数
END_STRUCT
END_TYPE
