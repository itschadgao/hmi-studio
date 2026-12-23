// Modbus CRC16 校验
FUNCTION FC_Crc16Modbus : WORD
// 计算 Modbus RTU 的 CRC16，用于自由口通讯的组帧和校验
// - 初值 16#FFFF，多项式 16#A001；报文中低字节在前、高字节在后
VAR_INPUT
    Data            : ARRAY[0..255] OF BYTE;   // 报文字节
    Length          : INT;                     // 参与计算的字节数 0~256，不含校验本身
END_VAR
VAR
    n               : INT;
    i               : INT;
    k               : INT;
    crc             : WORD;
END_VAR

n := Length;
IF n > 256 THEN
    n := 256;
END_IF;
crc := 16#FFFF;
FOR i := 0 TO n - 1 DO
    crc := crc XOR BYTE_TO_WORD(Data[i]);
    FOR k := 1 TO 8 DO
        IF (crc AND 16#0001) = 16#0001 THEN
            crc := SHR(crc, 1) XOR 16#A001;
        ELSE
            crc := SHR(crc, 1);
        END_IF;
    END_FOR;
END_FOR;
FC_Crc16Modbus := crc;
END_FUNCTION
