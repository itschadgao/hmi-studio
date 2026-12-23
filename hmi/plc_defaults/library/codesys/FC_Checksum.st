// 异或与累加校验
FUNCTION FC_Checksum : BYTE
// 计算异或校验（BCC），同时给出累加和与 LRC，用于仪表、扫码枪和自定义协议
VAR_INPUT
    Data            : ARRAY[0..255] OF BYTE;   // 报文字节
    First           : INT;                     // 起始下标 0~255
    Length          : INT;                     // 参与计算的字节数，超出数组的部分不计
END_VAR
VAR_OUTPUT
    Sum8            : BYTE;                    // 累加和的低 8 位
    Lrc             : BYTE;                    // 累加和取补，Modbus ASCII 使用
END_VAR
VAR
    i               : INT;
    last            : INT;
    total           : INT;
    bcc             : BYTE;
END_VAR

bcc := 16#00;
total := 0;
IF (First >= 0) AND (First <= 255) AND (Length > 0) THEN
    IF Length > 256 - First THEN
        last := 255;
    ELSE
        last := First + Length - 1;
    END_IF;
    FOR i := First TO last DO
        bcc := bcc XOR Data[i];
        total := (total + BYTE_TO_INT(Data[i])) MOD 256;
    END_FOR;
END_IF;
Sum8 := INT_TO_BYTE(total);
Lrc := INT_TO_BYTE((256 - total) MOD 256);
FC_Checksum := bcc;
END_FUNCTION
