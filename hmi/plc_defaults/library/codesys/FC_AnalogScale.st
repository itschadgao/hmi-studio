// 模拟量量程转换
FUNCTION FC_AnalogScale : REAL
VAR_INPUT
	Raw : INT; // 通道原始值
	RawLow : INT; // 原始值下限，如 0
	RawHigh : INT; // 原始值上限，如 27648
	EngLow : REAL; // 工程量下限
	EngHigh : REAL; // 工程量上限
END_VAR
VAR_OUTPUT
	Bad : BOOL; // 量程无效或信号超出测量范围，此时返回工程量下限
END_VAR
VAR
	span : REAL;
	margin : REAL;
	value : REAL;
END_VAR

span := INT_TO_REAL(RawHigh) - INT_TO_REAL(RawLow);
value := INT_TO_REAL(Raw);
// 允许约 17.6% 的超量程（27648 对应 32511）
margin := span * 0.176;
Bad := span <= 0.0
	OR value > INT_TO_REAL(RawHigh) + margin
	OR value < INT_TO_REAL(RawLow) - margin;
IF Bad THEN
	FC_AnalogScale := EngLow;
ELSE
	FC_AnalogScale := EngLow + (value - INT_TO_REAL(RawLow)) * (EngHigh - EngLow) / span;
END_IF
END_FUNCTION
