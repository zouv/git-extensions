//! Windows 资源管理器右键菜单 Shell 扩展（IContextMenu）。
//!
//! 经典注册表菜单用 `ExtendedSubCommandsKey` 时整棵级联树最多只能渲染 16 项；
//! 本 DLL 由 Explorer 直接加载，动态构建菜单，菜单项数量不再受该限制。
//! 菜单目录、配置与图标由主程序写入 `%LOCALAPPDATA%\git-extensions\`，DLL 只读。

#![cfg(windows)]

use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

#[path = "../../shell-shared/menu.rs"]
mod shared;
use shared::{default_placement, shell_action_supported, SHELL_ACTIONS};

type HRESULT = i32;
type HANDLE = *mut c_void;
type HWND = *mut c_void;
type HINSTANCE = *mut c_void;
type HMENU = *mut c_void;
type HICON = *mut c_void;
type HBITMAP = *mut c_void;
type HGDIOBJ = *mut c_void;
type HKEY = *mut c_void;
type HGLOBAL = *mut c_void;
type BOOL = i32;

const S_OK: HRESULT = 0;
const S_FALSE: HRESULT = 1;
const E_NOINTERFACE: HRESULT = 0x8000_4002u32 as i32;
const E_NOTIMPL: HRESULT = 0x8000_4001u32 as i32;
const E_FAIL: HRESULT = 0x8000_4005u32 as i32;
const CLASS_E_CLASSNOTAVAILABLE: HRESULT = 0x8004_0111u32 as i32;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;
const MF_BYPOSITION: u32 = 0x0400;
const MF_BYCOMMAND: u32 = 0x0000;

const CF_HDROP: u16 = 15;
const DVASPECT_CONTENT: u32 = 1;
const TYMED_HGLOBAL: u32 = 1;

const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const SW_SHOWNORMAL: i32 = 1;

const LR_LOADFROMFILE: u32 = 0x0010;
const IMAGE_ICON: u32 = 1;

const GCS_HELPTEXTW: u32 = 5;
const GCS_VERBW: u32 = 4;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const IID_IUNKNOWN: Guid = Guid { data1: 0, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
const IID_ICLASSFACTORY: Guid = Guid { data1: 1, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
const IID_ISHELLEXTINIT: Guid = Guid { data1: 0x0002_14E8, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
const IID_ICONTEXTMENU: Guid = Guid { data1: 0x0002_14E4, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };

fn shell_clsid() -> Guid {
    // {8F2A5C1E-6D4B-4E3A-9A7C-1B2D3E4F5A6B}
    Guid {
        data1: 0x8F2A_5C1E,
        data2: 0x6D4B,
        data3: 0x4E3A,
        data4: [0x9A, 0x7C, 0x1B, 0x2D, 0x3E, 0x4F, 0x5A, 0x6B],
    }
}

#[repr(C)]
struct FORMATETC {
    cf_format: u16,
    ptd: *mut c_void,
    dw_aspect: u32,
    lindex: i32,
    tymed: u32,
}

#[repr(C)]
struct STGMEDIUM {
    tymed: u32,
    union: u64,
    p_unk_for_release: *mut c_void,
}

#[repr(C)]
struct IDataObjectVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    get_data: unsafe extern "system" fn(*mut c_void, *const FORMATETC, *mut STGMEDIUM) -> HRESULT,
}

#[repr(C)]
struct IDataObject {
    lp_vtbl: *const IDataObjectVtbl,
}

#[repr(C)]
struct CMINVOKECOMMANDINFO {
    cb_size: u32,
    f_mask: u32,
    hwnd: HWND,
    lp_verb: *const u8,
    lp_parameters: *const u8,
    lp_directory: *const u8,
    n_show: i32,
    dw_hot_key: u32,
    h_icon: HANDLE,
}

#[repr(C)]
struct ICONINFO {
    f_icon: BOOL,
    x_hotspot: u32,
    y_hotspot: u32,
    hbm_mask: HBITMAP,
    hbm_color: HBITMAP,
}

#[repr(C)]
struct STARTUPINFOW {
    cb: u32,
    lp_reserved: *mut u16,
    lp_desktop: *mut u16,
    lp_title: *mut u16,
    dw_x: u32,
    dw_y: u32,
    dw_x_size: u32,
    dw_y_size: u32,
    dw_x_count_chars: u32,
    dw_y_count_chars: u32,
    dw_fill_attribute: u32,
    dw_flags: u32,
    w_show_window: u16,
    cb_reserved2: u16,
    lp_reserved2: *mut u8,
    h_std_input: HANDLE,
    h_std_output: HANDLE,
    h_std_error: HANDLE,
}

#[repr(C)]
struct PROCESS_INFORMATION {
    h_process: HANDLE,
    h_thread: HANDLE,
    dw_process_id: u32,
    dw_thread_id: u32,
}

#[link(name = "shell32")]
extern "system" {
    fn DragQueryFileW(hdrop: HGLOBAL, file_index: u32, file_name: *mut u16, cch: u32) -> u32;
    fn SHGetPathFromIDListW(pidl: *const c_void, psz: *mut u16) -> BOOL;
    fn ExtractIconExW(file: *const u16, icon_index: i32, large: *mut HICON, small: *mut HICON, icons: u32) -> u32;
}

#[link(name = "ole32")]
extern "system" {
    fn ReleaseStgMedium(pmedium: *mut STGMEDIUM);
}

#[link(name = "user32")]
extern "system" {
    fn CreatePopupMenu() -> HMENU;
    fn DestroyMenu(hmenu: HMENU) -> BOOL;
    fn GetMenuItemCount(hmenu: HMENU) -> i32;
    fn AppendMenuW(hmenu: HMENU, flags: u32, new_item: usize, new_item_string: *const u16) -> BOOL;
    fn InsertMenuW(hmenu: HMENU, position: u32, flags: u32, new_item: usize, new_item_string: *const u16) -> BOOL;
    fn SetMenuItemBitmaps(hmenu: HMENU, position: u32, flags: u32, unchecked: HBITMAP, checked: HBITMAP) -> BOOL;
    fn LoadImageW(instance: HINSTANCE, name: *const u16, kind: u32, cx: i32, cy: i32, load: u32) -> HANDLE;
    fn GetIconInfo(icon: HICON, info: *mut ICONINFO) -> BOOL;
    fn DestroyIcon(icon: HICON) -> BOOL;
}

#[link(name = "gdi32")]
extern "system" {
    fn DeleteObject(object: HGDIOBJ) -> BOOL;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetFileAttributesW(path: *const u16) -> u32;
    fn CreateProcessW(
        application_name: *const u16,
        command_line: *mut u16,
        process_attributes: *mut c_void,
        thread_attributes: *mut c_void,
        inherit_handles: BOOL,
        creation_flags: u32,
        environment: *mut c_void,
        current_directory: *const u16,
        startup_info: *mut STARTUPINFOW,
        process_information: *mut PROCESS_INFORMATION,
    ) -> BOOL;
    fn CloseHandle(handle: HANDLE) -> BOOL;
}

fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value).encode_wide().chain(std::iter::once(0)).collect()
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
}

fn local_app_data_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|base| base.join("git-extensions"))
}

fn quote_windows_argument(argument: &str) -> String {
    let mut quoted = String::with_capacity(argument.len() + 2);
    quoted.push('"');
    let mut backslashes = 0usize;
    for character in argument.chars() {
        match character {
            '\\' => backslashes += 1,
            '"' => {
                quoted.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            }
            _ => {
                quoted.extend(std::iter::repeat('\\').take(backslashes));
                backslashes = 0;
                quoted.push(character);
            }
        }
    }
    quoted.extend(std::iter::repeat('\\').take(backslashes * 2));
    quoted.push('"');
    quoted
}

struct MenuConfig {
    exe: String,
    always_show_all: bool,
    placements: Vec<(String, String)>,
}

impl MenuConfig {
    fn load() -> Option<Self> {
        let path = local_app_data_dir()?.join("menu-config.txt");
        let raw = std::fs::read_to_string(path).ok()?;
        let mut config = MenuConfig { exe: String::new(), always_show_all: false, placements: Vec::new() };
        for line in raw.lines() {
            let Some((key, value)) = line.split_once('=') else { continue; };
            match key {
                "exe" => config.exe = value.trim().to_owned(),
                "always" => config.always_show_all = value.trim() == "1",
                _ => config.placements.push((key.to_owned(), value.trim().to_owned())),
            }
        }
        Some(config)
    }

    fn placement(&self, action: &str) -> String {
        self.placements
            .iter()
            .find(|(id, _)| id == action)
            .map(|(_, placement)| placement.clone())
            .unwrap_or_else(|| default_placement(action).to_owned())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ContextKind {
    Directory,
    Background,
    File,
}

#[repr(C)]
struct IShellExtInitVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    initialize: unsafe extern "system" fn(*mut c_void, *const c_void, *mut IDataObject, *mut HKEY) -> HRESULT,
}

#[repr(C)]
struct IContextMenuVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    query_context_menu: unsafe extern "system" fn(*mut c_void, HMENU, u32, u32, u32, u32) -> HRESULT,
    invoke_command: unsafe extern "system" fn(*mut c_void, *const CMINVOKECOMMANDINFO) -> HRESULT,
    get_command_string: unsafe extern "system" fn(*mut c_void, usize, u32, *mut u32, *mut u16, u32) -> HRESULT,
}

#[repr(C)]
struct ShellExt {
    init_vtbl: *const IShellExtInitVtbl,
    menu_vtbl: *const IContextMenuVtbl,
    refcount: AtomicU32,
    target_path: Option<String>,
    folder_path: Option<String>,
    context: ContextKind,
    commands: Vec<(u32, &'static str)>,
    bitmaps: Vec<HGDIOBJ>,
}

impl Drop for ShellExt {
    fn drop(&mut self) {
        for bitmap in self.bitmaps.drain(..) {
            if !bitmap.is_null() {
                unsafe { DeleteObject(bitmap) };
            }
        }
    }
}

impl ShellExt {
    unsafe fn add_ref(&self) -> u32 {
        self.refcount.fetch_add(1, Ordering::SeqCst) + 1
    }

    unsafe fn release(this: *mut ShellExt) -> u32 {
        let remaining = (*this).refcount.fetch_sub(1, Ordering::SeqCst) - 1;
        if remaining == 0 {
            drop(Box::from_raw(this));
        }
        remaining
    }

    unsafe fn menu_pointer(this: *mut ShellExt) -> *mut c_void {
        (this as *mut u8).add(std::mem::size_of::<*const IShellExtInitVtbl>()) as *mut c_void
    }
}

unsafe fn init_base(this: *mut c_void) -> *mut ShellExt {
    this as *mut ShellExt
}

unsafe fn menu_base(this: *mut c_void) -> *mut ShellExt {
    (this as *mut u8).sub(std::mem::size_of::<*const IShellExtInitVtbl>()) as *mut ShellExt
}

unsafe extern "system" fn init_query_interface(this: *mut c_void, riid: *const Guid, ppv: *mut *mut c_void) -> HRESULT {
    if riid.is_null() || ppv.is_null() { return E_NOINTERFACE; }
    let base = init_base(this);
    let requested = *riid;
    let result = if requested == IID_IUNKNOWN || requested == IID_ISHELLEXTINIT {
        base as *mut c_void
    } else if requested == IID_ICONTEXTMENU {
        ShellExt::menu_pointer(base)
    } else {
        return E_NOINTERFACE;
    };
    *ppv = result;
    (*base).add_ref();
    S_OK
}

unsafe extern "system" fn init_add_ref(this: *mut c_void) -> u32 {
    if this.is_null() { return 0; }
    (*init_base(this)).add_ref()
}

unsafe extern "system" fn init_release(this: *mut c_void) -> u32 {
    if this.is_null() { return 0; }
    ShellExt::release(init_base(this))
}

unsafe extern "system" fn menu_query_interface(this: *mut c_void, riid: *const Guid, ppv: *mut *mut c_void) -> HRESULT {
    if riid.is_null() || ppv.is_null() { return E_NOINTERFACE; }
    let base = menu_base(this);
    let requested = *riid;
    let result = if requested == IID_IUNKNOWN || requested == IID_ISHELLEXTINIT {
        base as *mut c_void
    } else if requested == IID_ICONTEXTMENU {
        this
    } else {
        return E_NOINTERFACE;
    };
    *ppv = result;
    (*base).add_ref();
    S_OK
}

unsafe extern "system" fn menu_add_ref(this: *mut c_void) -> u32 {
    if this.is_null() { return 0; }
    (*menu_base(this)).add_ref()
}

unsafe extern "system" fn menu_release(this: *mut c_void) -> u32 {
    if this.is_null() { return 0; }
    ShellExt::release(menu_base(this))
}

static INIT_VTBL: IShellExtInitVtbl = IShellExtInitVtbl {
    query_interface: init_query_interface,
    add_ref: init_add_ref,
    release: init_release,
    initialize: shell_initialize,
};

static MENU_VTBL: IContextMenuVtbl = IContextMenuVtbl {
    query_interface: menu_query_interface,
    add_ref: menu_add_ref,
    release: menu_release,
    query_context_menu: shell_query_context_menu,
    invoke_command: shell_invoke_command,
    get_command_string: shell_get_command_string,
};

fn drag_query_paths(hdrop: HGLOBAL) -> Vec<String> {
    let mut paths = Vec::new();
    unsafe {
        let count = DragQueryFileW(hdrop, u32::MAX, std::ptr::null_mut(), 0);
        for index in 0..count {
            let length = DragQueryFileW(hdrop, index, std::ptr::null_mut(), 0);
            if length == 0 { continue; }
            let mut buffer = vec![0u16; length as usize + 1];
            let copied = DragQueryFileW(hdrop, index, buffer.as_mut_ptr(), length + 1);
            if copied > 0 {
                paths.push(String::from_utf16_lossy(&buffer[..copied as usize]));
            }
        }
    }
    paths
}

unsafe fn read_selected_path(object: &mut ShellExt, data_object: *mut IDataObject) {
    if data_object.is_null() { return; }
    let format = FORMATETC {
        cf_format: CF_HDROP,
        ptd: std::ptr::null_mut(),
        dw_aspect: DVASPECT_CONTENT,
        lindex: -1,
        tymed: TYMED_HGLOBAL,
    };
    let mut medium = STGMEDIUM { tymed: 0, union: 0, p_unk_for_release: std::ptr::null_mut() };
    let get_data = (*(*data_object).lp_vtbl).get_data;
    let hr = get_data(data_object as *mut c_void, &format, &mut medium);
    if hr == S_OK && medium.tymed == TYMED_HGLOBAL {
        let paths = drag_query_paths(medium.union as HGLOBAL);
        if let Some(first) = paths.first() {
            let wide_path = wide(first);
            let attributes = GetFileAttributesW(wide_path.as_ptr());
            let is_dir = attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
            object.context = if is_dir { ContextKind::Directory } else { ContextKind::File };
            object.target_path = Some(first.clone());
        }
    }
    if medium.tymed != 0 {
        ReleaseStgMedium(&mut medium);
    }
}

unsafe extern "system" fn shell_initialize(
    this: *mut c_void,
    pidl_folder: *const c_void,
    data_object: *mut IDataObject,
    _hkey_prog_id: *mut HKEY,
) -> HRESULT {
    let object = &mut *init_base(this);
    if !pidl_folder.is_null() {
        let mut buffer = vec![0u16; 1024];
        if SHGetPathFromIDListW(pidl_folder, buffer.as_mut_ptr()) != 0 {
            let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
            object.folder_path = Some(String::from_utf16_lossy(&buffer[..end]));
        }
    }
    read_selected_path(object, data_object);
    if object.target_path.is_none() {
        if let Some(folder) = object.folder_path.clone() {
            object.target_path = Some(folder);
            object.context = ContextKind::Background;
        }
    } else if object.folder_path.is_some() && object.folder_path == object.target_path {
        // 目录背景菜单在部分 Explorer 版本中也会通过 CF_HDROP 带上当前文件夹。
        object.context = ContextKind::Background;
    }
    S_OK
}

unsafe fn bitmap_from_icon(icon: HICON) -> Option<HGDIOBJ> {
    if icon.is_null() { return None; }
    let mut info = ICONINFO {
        f_icon: 0,
        x_hotspot: 0,
        y_hotspot: 0,
        hbm_mask: std::ptr::null_mut(),
        hbm_color: std::ptr::null_mut(),
    };
    let ok = GetIconInfo(icon, &mut info) != 0;
    DestroyIcon(icon);
    if !ok { return None; }
    if !info.hbm_mask.is_null() {
        DeleteObject(info.hbm_mask);
    }
    if info.hbm_color.is_null() { None } else { Some(info.hbm_color as HGDIOBJ) }
}

unsafe fn load_file_icon_bitmap(path: &Path) -> Option<HGDIOBJ> {
    if !path.is_file() { return None; }
    let name = wide_path(path);
    let icon = LoadImageW(std::ptr::null_mut(), name.as_ptr(), IMAGE_ICON, 16, 16, LR_LOADFROMFILE) as HICON;
    bitmap_from_icon(icon)
}

unsafe fn load_exe_icon_bitmap(exe: &str) -> Option<HGDIOBJ> {
    let file = wide(exe);
    let mut small: HICON = std::ptr::null_mut();
    let count = ExtractIconExW(file.as_ptr(), 0, std::ptr::null_mut(), &mut small, 1);
    if count == 0 { return None; }
    bitmap_from_icon(small)
}

struct Ids {
    first: u32,
    limit: u32,
    next: u32,
}

impl Ids {
    fn can_add(&self) -> bool {
        self.next <= self.limit.saturating_sub(self.first)
    }

    fn allocate(&mut self) -> Option<(u32, u32)> {
        if !self.can_add() { return None; }
        let offset = self.next;
        self.next += 1;
        Some((offset, self.first + offset))
    }
}

unsafe fn add_menu_item(
    object: &mut ShellExt,
    menu: HMENU,
    ids: &mut Ids,
    action: &'static str,
    label: &str,
    icon: Option<HGDIOBJ>,
    insert: Option<u32>,
) -> bool {
    let Some((offset, id)) = ids.allocate() else { return false; };
    let wide_label = wide(label);
    match insert {
        Some(position) => {
            InsertMenuW(menu, position, MF_BYPOSITION | MF_STRING, id as usize, wide_label.as_ptr());
        }
        None => {
            AppendMenuW(menu, MF_STRING, id as usize, wide_label.as_ptr());
        }
    }
    if let Some(bitmap) = icon {
        SetMenuItemBitmaps(menu, id, MF_BYCOMMAND, bitmap as HBITMAP, bitmap as HBITMAP);
        object.bitmaps.push(bitmap);
    }
    object.commands.push((offset, action));
    true
}

unsafe extern "system" fn shell_query_context_menu(
    this: *mut c_void,
    hmenu: HMENU,
    index_menu: u32,
    id_cmd_first: u32,
    id_cmd_last: u32,
    _flags: u32,
) -> HRESULT {
    let object = &mut *menu_base(this);
    object.commands.clear();
    let Some(config) = MenuConfig::load() else { return S_OK; };
    if config.exe.is_empty() { return S_OK; }
    let file_context = object.context == ContextKind::File;
    let background = object.context == ContextKind::Background;
    let mut placements: Vec<(&'static str, String)> = Vec::new();
    for spec in SHELL_ACTIONS {
        if shell_action_supported(spec.id, file_context, background) {
            placements.push((spec.id, config.placement(spec.id)));
        }
    }
    let icon_dir = local_app_data_dir().map(|base| base.join("menu-icons"));
    let mut ids = Ids { first: id_cmd_first, limit: id_cmd_last, next: 0 };
    let popup = CreatePopupMenu();
    let mut cascade_count = 0usize;
    if !config.always_show_all {
        let mut first_group = true;
        for group in 0u8..4 {
            let items: Vec<&'static str> = placements
                .iter()
                .filter(|(id, placement)| {
                    placement == "cascade"
                        && SHELL_ACTIONS.iter().any(|spec| *spec.id == **id && spec.group == group)
                })
                .map(|(id, _)| *id)
                .collect();
            if items.is_empty() { continue; }
            if !first_group {
                AppendMenuW(popup, MF_SEPARATOR, 0, std::ptr::null());
            }
            for id in items {
                let icon = icon_dir.as_deref().and_then(|dir| {
                    let spec = SHELL_ACTIONS.iter().find(|spec| spec.id == id)?;
                    load_file_icon_bitmap(&dir.join(spec.icon))
                });
                if add_menu_item(object, popup, &mut ids, id, SHELL_ACTIONS.iter().find(|s| s.id == id).unwrap().label, icon, None) {
                    cascade_count += 1;
                }
            }
            first_group = false;
        }
        let others: Vec<&'static str> = placements
            .iter()
            .filter(|(_, placement)| placement == "others")
            .map(|(id, _)| *id)
            .collect();
        if !others.is_empty() {
            let others_menu = CreatePopupMenu();
            let mut first_others_group = true;
            for group in 0u8..4 {
                let items: Vec<&'static str> = others
                    .iter()
                    .copied()
                    .filter(|id| SHELL_ACTIONS.iter().any(|spec| spec.id == *id && spec.group == group))
                    .collect();
                if items.is_empty() { continue; }
                if !first_others_group {
                    AppendMenuW(others_menu, MF_SEPARATOR, 0, std::ptr::null());
                }
                for id in items {
                    let icon = icon_dir.as_deref().and_then(|dir| {
                        let spec = SHELL_ACTIONS.iter().find(|spec| spec.id == id)?;
                        load_file_icon_bitmap(&dir.join(spec.icon))
                    });
                    if add_menu_item(object, others_menu, &mut ids, id, SHELL_ACTIONS.iter().find(|s| s.id == id).unwrap().label, icon, None) {
                        cascade_count += 1;
                    }
                }
                first_others_group = false;
            }
            if !first_group {
                AppendMenuW(popup, MF_SEPARATOR, 0, std::ptr::null());
            }
            let others_label = wide("Others");
            AppendMenuW(popup, MF_POPUP | MF_STRING, others_menu as usize, others_label.as_ptr());
        }
    }
    let mut position = index_menu;
    if !config.always_show_all && !object.commands.is_empty() {
        let title = wide("Git Extensions");
        InsertMenuW(hmenu, position, MF_BYPOSITION | MF_POPUP | MF_STRING, popup as usize, title.as_ptr());
        if let Some(icon) = load_exe_icon_bitmap(&config.exe) {
            SetMenuItemBitmaps(hmenu, position, MF_BYPOSITION, icon as HBITMAP, icon as HBITMAP);
            object.bitmaps.push(icon);
        }
        position += 1;
    } else {
        DestroyMenu(popup);
    }

    let mut top_actions: Vec<&'static str> = Vec::new();
    for (id, placement) in &placements {
        if config.always_show_all {
            if placement != "hidden" { top_actions.push(*id); }
        } else if placement == "top" {
            top_actions.push(*id);
        }
    }
    top_actions.sort_by_key(|id| SHELL_ACTIONS.iter().position(|spec| spec.id == *id));
    for id in top_actions {
        let spec = SHELL_ACTIONS.iter().find(|spec| spec.id == id).unwrap();
        let label = format!("GitExt {}", spec.label);
        if add_menu_item(object, hmenu, &mut ids, id, &label, None, Some(position)) {
            position += 1;
        }
    }
    let _ = cascade_count;
    ids.next as HRESULT
}

unsafe extern "system" fn shell_invoke_command(
    this: *mut c_void,
    command: *const CMINVOKECOMMANDINFO,
) -> HRESULT {
    let object = &mut *menu_base(this);
    if command.is_null() { return E_FAIL; }
    let verb = (*command).lp_verb as usize;
    if verb > 0xFFFF { return E_FAIL; }
    let Some((_, action)) = object.commands.iter().find(|(offset, _)| *offset as usize == verb) else {
        return E_FAIL;
    };
    let Some(config) = MenuConfig::load() else { return E_FAIL; };
    if config.exe.is_empty() { return E_FAIL; }
    let exe = config.exe;
    let mut line = format!("{} --explorer-action {action}", quote_windows_argument(&exe));
    if *action != "settings" {
        let Some(path) = object.target_path.clone() else { return E_FAIL; };
        line.push_str(" --path ");
        line.push_str(&quote_windows_argument(&path));
    }
    if spawn_process(&exe, &line) { S_OK } else { E_FAIL }
}

fn spawn_process(exe: &str, command_line: &str) -> bool {
    unsafe {
        let exe_wide = wide(exe);
        let mut line_wide: Vec<u16> = OsStr::new(command_line).encode_wide().chain(std::iter::once(0)).collect();
        let mut startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            lp_reserved: std::ptr::null_mut(),
            lp_desktop: std::ptr::null_mut(),
            lp_title: std::ptr::null_mut(),
            dw_x: 0,
            dw_y: 0,
            dw_x_size: 0,
            dw_y_size: 0,
            dw_x_count_chars: 0,
            dw_y_count_chars: 0,
            dw_fill_attribute: 0,
            dw_flags: 0,
            w_show_window: SW_SHOWNORMAL as u16,
            cb_reserved2: 0,
            lp_reserved2: std::ptr::null_mut(),
            h_std_input: std::ptr::null_mut(),
            h_std_output: std::ptr::null_mut(),
            h_std_error: std::ptr::null_mut(),
        };
        let mut info = PROCESS_INFORMATION {
            h_process: std::ptr::null_mut(),
            h_thread: std::ptr::null_mut(),
            dw_process_id: 0,
            dw_thread_id: 0,
        };
        let ok = CreateProcessW(
            exe_wide.as_ptr(),
            line_wide.as_mut_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            CREATE_NO_WINDOW,
            std::ptr::null_mut(),
            std::ptr::null(),
            &mut startup,
            &mut info,
        );
        if ok != 0 {
            if !info.h_process.is_null() { CloseHandle(info.h_process); }
            if !info.h_thread.is_null() { CloseHandle(info.h_thread); }
            true
        } else {
            false
        }
    }
}

unsafe extern "system" fn shell_get_command_string(
    this: *mut c_void,
    id_cmd: usize,
    flags: u32,
    _reserved: *mut u32,
    name: *mut u16,
    max: u32,
) -> HRESULT {
    let object = &mut *menu_base(this);
    let offset = id_cmd as u32;
    let Some((_, action)) = object.commands.iter().find(|(item_offset, _)| *item_offset == offset) else {
        return E_FAIL;
    };
    if flags == GCS_VERBW || flags == GCS_HELPTEXTW {
        if name.is_null() || max == 0 { return E_FAIL; }
        let text = wide(action);
        let copy = text.len().min(max as usize);
        std::ptr::copy_nonoverlapping(text.as_ptr(), name, copy);
    } else {
        return E_NOTIMPL;
    }
    S_OK
}

#[repr(C)]
struct IClassFactoryVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    create_instance: unsafe extern "system" fn(*mut c_void, *mut c_void, *const Guid, *mut *mut c_void) -> HRESULT,
    lock_server: unsafe extern "system" fn(*mut c_void, BOOL) -> HRESULT,
}

#[repr(C)]
struct ClassFactory {
    vtbl: *const IClassFactoryVtbl,
    refcount: AtomicU32,
}

static CLASS_FACTORY_VTBL: IClassFactoryVtbl = IClassFactoryVtbl {
    query_interface: factory_query_interface,
    add_ref: factory_add_ref,
    release: factory_release,
    create_instance: factory_create_instance,
    lock_server: factory_lock_server,
};

unsafe extern "system" fn factory_query_interface(this: *mut c_void, riid: *const Guid, ppv: *mut *mut c_void) -> HRESULT {
    if riid.is_null() || ppv.is_null() { return E_NOINTERFACE; }
    let requested = *riid;
    if requested == IID_IUNKNOWN || requested == IID_ICLASSFACTORY {
        *ppv = this;
        (*this.cast::<ClassFactory>()).refcount.fetch_add(1, Ordering::SeqCst);
        S_OK
    } else {
        E_NOINTERFACE
    }
}

unsafe extern "system" fn factory_add_ref(this: *mut c_void) -> u32 {
    (*this.cast::<ClassFactory>()).refcount.fetch_add(1, Ordering::SeqCst) + 1
}

unsafe extern "system" fn factory_release(this: *mut c_void) -> u32 {
    let remaining = (*this.cast::<ClassFactory>()).refcount.fetch_sub(1, Ordering::SeqCst) - 1;
    if remaining == 0 {
        drop(Box::from_raw(this.cast::<ClassFactory>()));
    }
    remaining
}

unsafe extern "system" fn factory_create_instance(
    _this: *mut c_void,
    outer: *mut c_void,
    riid: *const Guid,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if ppv.is_null() { return E_FAIL; }
    *ppv = std::ptr::null_mut();
    if !outer.is_null() { return CLASS_E_CLASSNOTAVAILABLE; }
    if riid.is_null() { return E_NOINTERFACE; }
    let requested = *riid;
    if requested != IID_IUNKNOWN && requested != IID_ISHELLEXTINIT && requested != IID_ICONTEXTMENU {
        return E_NOINTERFACE;
    }
    let raw = Box::into_raw(Box::new(ShellExt {
        init_vtbl: &INIT_VTBL,
        menu_vtbl: &MENU_VTBL,
        refcount: AtomicU32::new(1),
        target_path: None,
        folder_path: None,
        context: ContextKind::Directory,
        commands: Vec::new(),
        bitmaps: Vec::new(),
    }));
    *ppv = if requested == IID_ICONTEXTMENU {
        ShellExt::menu_pointer(raw)
    } else {
        raw as *mut c_void
    };
    S_OK
}

unsafe extern "system" fn factory_lock_server(_this: *mut c_void, _lock: BOOL) -> HRESULT {
    S_OK
}

#[no_mangle]
pub extern "system" fn DllMain(_instance: HINSTANCE, _reason: u32, _reserved: *mut c_void) -> BOOL {
    1
}

#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}

#[no_mangle]
pub extern "system" fn DllGetClassObject(
    rclsid: *const Guid,
    riid: *const Guid,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if rclsid.is_null() || riid.is_null() || ppv.is_null() { return E_NOINTERFACE; }
    unsafe {
        if *rclsid != shell_clsid() { return CLASS_E_CLASSNOTAVAILABLE; }
        let requested = *riid;
        if requested != IID_IUNKNOWN && requested != IID_ICLASSFACTORY {
            return E_NOINTERFACE;
        }
        *ppv = Box::into_raw(Box::new(ClassFactory {
            vtbl: &CLASS_FACTORY_VTBL,
            refcount: AtomicU32::new(1),
        })) as *mut c_void;
    }
    S_OK
}

#[no_mangle]
pub extern "system" fn DllRegisterServer() -> HRESULT {
    S_OK
}

#[no_mangle]
pub extern "system" fn DllUnregisterServer() -> HRESULT {
    S_OK
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    unsafe fn test_menu(local_app_data: &Path) -> (i32, usize) {
        let dir = local_app_data.join("git-extensions");
        std::fs::create_dir_all(&dir).unwrap();
        let mut config = String::from("exe=C:\\GitExt\\GitExtensions.exe\nalways=0\n");
        for spec in SHELL_ACTIONS {
            let placement = if spec.group == 2 { "others" } else { "cascade" };
            config.push_str(&format!("{}={}\n", spec.id, placement));
        }
        config.push_str("commit=top\nopen-repository=top\n");
        std::fs::write(dir.join("menu-config.txt"), config).unwrap();
        let raw = Box::into_raw(Box::new(ShellExt {
            init_vtbl: &INIT_VTBL,
            menu_vtbl: &MENU_VTBL,
            refcount: AtomicU32::new(1),
            target_path: Some("C:\\repo".into()),
            folder_path: Some("C:\\repo".into()),
            context: ContextKind::Directory,
            commands: Vec::new(),
            bitmaps: Vec::new(),
        }));
        let menu = CreatePopupMenu();
        let result = ((*(*raw).menu_vtbl).query_context_menu)(
            ShellExt::menu_pointer(raw),
            menu,
            0,
            100,
            1000,
            0,
        );
        let commands = (*raw).commands.len();
        let count = GetMenuItemCount(menu);
        DestroyMenu(menu);
        drop(Box::from_raw(raw));
        let _ = (result, count);
        (result, commands)
    }

    #[test]
    fn com_factory_and_interfaces_build_menu() {
        let _guard = TEST_LOCK.lock().unwrap();
        unsafe {
            let temp = std::env::temp_dir().join(format!("ge-shell-ext-com-test-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&temp);
            let dir = temp.join("git-extensions");
            std::fs::create_dir_all(&dir).unwrap();
            let mut config = String::from("exe=C:\\GitExt\\GitExtensions.exe\nalways=1\n");
            for spec in SHELL_ACTIONS {
                config.push_str(&format!("{}={}\n", spec.id, spec.default_placement));
            }
            std::fs::write(dir.join("menu-config.txt"), config).unwrap();
            std::env::set_var("LOCALAPPDATA", &temp);

            let mut factory: *mut c_void = std::ptr::null_mut();
            assert_eq!(DllGetClassObject(&shell_clsid(), &IID_ICLASSFACTORY, &mut factory), S_OK);
            assert!(!factory.is_null());
            let factory_vtbl = *(factory as *const *const IClassFactoryVtbl);
            let mut init: *mut c_void = std::ptr::null_mut();
            assert_eq!(
                ((*factory_vtbl).create_instance)(factory, std::ptr::null_mut(), &IID_ISHELLEXTINIT, &mut init),
                S_OK
            );
            assert!(!init.is_null());
            let init_vtbl = *(init as *const *const IShellExtInitVtbl);
            let mut menu_ptr: *mut c_void = std::ptr::null_mut();
            assert_eq!(
                ((*init_vtbl).query_interface)(init, &IID_ICONTEXTMENU, &mut menu_ptr),
                S_OK
            );
            assert!(!menu_ptr.is_null());
            let menu_vtbl = *(menu_ptr as *const *const IContextMenuVtbl);
            let menu = CreatePopupMenu();
            let count = ((*menu_vtbl).query_context_menu)(menu_ptr, menu, 0, 100, 1000, 0);
            assert_eq!(count, 19);
            assert_eq!(GetMenuItemCount(menu), 19);
            DestroyMenu(menu);
            ((*menu_vtbl).release)(menu_ptr);
            ((*init_vtbl).release)(init);
            ((*factory_vtbl).release)(factory);
            let _ = std::fs::remove_dir_all(&temp);
        }
    }

    #[test]
    fn builds_unlimited_dynamic_menu_from_config() {
        let _guard = TEST_LOCK.lock().unwrap();
        let temp = std::env::temp_dir().join(format!("ge-shell-ext-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp);
        std::env::set_var("LOCALAPPDATA", &temp);
        let (result, commands) = unsafe { test_menu(&temp) };
        // 目录上下文 19 个可用动作全部进入菜单：不再受注册表级联的 16 项上限影响。
        assert_eq!(result, 19);
        assert_eq!(commands, 19);
        let _ = std::fs::remove_dir_all(&temp);
    }
}
