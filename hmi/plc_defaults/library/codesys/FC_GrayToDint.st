// 格雷码转整数
FUNCTION FC_GrayToDint : DINT
// 把绝对值编码器的格雷码转换为整数位置
// - 只取低 Bits 位，高位的状态位和报警位自动忽略
VAR_INPUT
    Gray            : DWORD;                   // 编码器原始值
    Bits            : INT;                     // 有效位数 1~31，如 12 位编码器填 12
END_VAR
VAR
    n               : INT;
    i               : INT;
    bitMask         : DWORD;
    shifted         : DWORD;
    code            : DWORD;
END_VAR

n := Bits;
IF n < 1 THEN
    n := 1;
ELSIF n > 31 THEN
    n := 31;
END_IF;
bitMask := 16#00000000;
FOR i := 1 TO n DO
    bitMask := SHL(bitMask, 1) OR 16#00000001;
END_FOR;

// 每一位等于自身与所有更高位的异或
shifted := Gray AND bitMask;
code := shifted;
FOR i := 1 TO n DO
    shifted := SHR(shifted, 1);
    code := code XOR shifted;
END_FOR;
FC_GrayToDint := DWORD_TO_DINT(code);
END_FUNCTION
