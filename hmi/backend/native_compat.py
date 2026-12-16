"""Native compatibility adjustments for newly synthesized MCGS projects.

The pinned primitive has image-use flags enabled despite empty images. Native
Pro 3.5.1.6963 reports four empty-picture warnings for the pump example. Keep
the always-serialized legacy picture descriptor; disable its use bit and the
metadata use bit. Never apply this to imported/cloned native user controls.
"""


def panel_fields(data, engine):
    row = engine.system(data, "TPCInfo")
    text = engine.f.archive(row["lbContext"]).decode("utf-16le")
    fields = text.removesuffix("\0").split(":")
    if not text.endswith("\0") or len(fields) < 4 or not all(field.isdecimal() for field in fields[1:3]):
        raise ValueError("MCGS 设备分辨率字段无法读取")
    return row, fields


def panel_resolution(data, engine):
    _, fields = panel_fields(data, engine)
    return int(fields[1]), int(fields[2])


def page_resolution(trailer):
    from mcs_window_archive import WindowSettings
    size = WindowSettings.parse(trailer).properties[6:8]
    if len(size) != 2 or any(field.vt != 3 or not 2 <= field.value <= 4096 for field in size):
        raise ValueError("MCGS 窗口分辨率不受支持")
    return size[0].value, size[1].value


def set_created_resolution(data, engine, width, height):
    row, fields = panel_fields(data, engine)
    current = int(fields[1]), int(fields[2])
    if current == (width, height):
        return
    fields[1:3] = [str(width), str(height)]
    row["lbContext"] = engine.f.wrap_like(row["lbContext"], (":".join(fields) + "\0").encode("utf-16le"))
    for page in data["WndUser"]["rows"]:
        original = page["lbObjects"]
        header, controls, trailer = engine.f.window(engine.f.archive(original))
        trailer = engine.f.page_properties(trailer, width=width, height=height)
        page["lbObjects"] = engine.f.wrap_like(original, engine.f.pack_window(header, controls, trailer))


def normalize_created_buttons(data,engine):
    from mcs_button_control import ButtonArchive
    from control_factory import record
    count=0
    for row in data["WndUser"]["rows"]:
        original=row["lbObjects"]
        header,records,trailer=engine.f.window(engine.f.archive(original))
        changed=[]
        for kind,payload in records:
            if kind==0x5027:
                button=ButtonArchive.parse(record(kind,payload))
                modern=button.metadata.properties
                # Only our known empty image descriptor is admitted. Do not
                # strip an unexpected image or guess its contents.
                if button.picture!=bytes.fromhex("80000000fffeff00") or modern.picture:
                    raise ValueError("New standard button contains an unexpected image")
                modern.words[0]=0
                modern.words[16]=0
                modern.picture=b""
                button.caption_words[0]&=~1
                payload=button.to_bytes()
                parsed=ButtonArchive.parse(record(kind,payload))
                if parsed.to_bytes()!=payload:raise ValueError("Button compatibility round-trip failed")
                count+=1
            changed.append((kind,payload))
        row["lbObjects"]=engine.f.wrap_like(original,engine.f.pack_window(header,changed,trailer))
    return count
