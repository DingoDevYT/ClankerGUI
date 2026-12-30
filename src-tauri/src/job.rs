use std::{
    ffi::c_void,
    io, mem, ptr,
    sync::{LazyLock, OnceLock},
};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{
        JobObjects::*,
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::{BELOW_NORMAL_PRIORITY_CLASS, IDLE_PRIORITY_CLASS},
    },
};

/// The numbers are percentages of the whole PC.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Limits {
    pub cpu: u32,
    pub memory: u32,
    /// The most every chat together may use of the processor.
    pub total_cpu: u32,
    /// Run only when nothing else wants the processor.
    pub idle: bool,
}

/// Holds every chat's job, so that one cap covers them all together. Each chat has a process of
/// its own that keeps it, and those find the same job by its name.
static ALL: LazyLock<Job> = LazyLock::new(|| Job::new(GROUP.get()).expect("Windows can create a job"));
static GROUP: OnceLock<String> = OnceLock::new();

/// Call before any job is made.
pub fn share(name: &str) {
    let _ = GROUP.set(name.into());
}

/// Bytes of physical memory in this PC.
pub fn total_memory() -> u64 {
    unsafe {
        let mut status: MEMORYSTATUSEX = mem::zeroed();
        status.dwLength = mem::size_of_val(&status) as u32;
        GlobalMemoryStatusEx(&mut status);
        status.ullTotalPhys
    }
}

/// Ties a process and everything it starts to this value: dropping it, or the app
/// exiting for any reason, ends the whole process tree.
pub struct Job(HANDLE);

unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    fn new(name: Option<&String>) -> io::Result<Self> {
        let name = name.map(|name| name.encode_utf16().chain([0]).collect::<Vec<u16>>());
        let handle = unsafe { CreateJobObjectW(ptr::null(), name.as_ref().map_or(ptr::null(), |name| name.as_ptr())) };
        if handle.is_null() { Err(io::Error::last_os_error()) } else { Ok(Self(handle)) }
    }

    pub fn containing(process: HANDLE, limits: Limits) -> io::Result<Self> {
        let job = Self::new(None)?;
        job.limit(limits)?;
        ALL.add(process)?;
        job.add(process)?;
        Ok(job)
    }

    /// Can be changed at any time, and applies at once to everything already running.
    pub fn limit(&self, limits: Limits) -> io::Result<()> {
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PRIORITY_CLASS;
        info.BasicLimitInformation.PriorityClass =
            if limits.idle { IDLE_PRIORITY_CLASS } else { BELOW_NORMAL_PRIORITY_CLASS };
        info.JobMemoryLimit = (total_memory() / 100 * limits.memory.clamp(1, 100) as u64) as usize;
        self.set(JobObjectExtendedLimitInformation, &info)?;
        // Windows takes a nested job's cap as a share of its parent's, not of the whole PC.
        let total = limits.total_cpu.clamp(1, 100);
        ALL.cap_cpu(total * 100)?;
        self.cap_cpu(limits.cpu * 10_000 / total)
    }

    /// `rate` is in hundredths of a percent.
    fn cap_cpu(&self, rate: u32) -> io::Result<()> {
        let mut cap: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION = unsafe { mem::zeroed() };
        cap.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
        cap.Anonymous.CpuRate = rate.clamp(1, 10_000);
        self.set(JobObjectCpuRateControlInformation, &cap)
    }

    fn set<T>(&self, class: JOBOBJECTINFOCLASS, value: &T) -> io::Result<()> {
        let (value, size) = (value as *const T as *const c_void, mem::size_of::<T>() as u32);
        check(unsafe { SetInformationJobObject(self.0, class, value, size) })
    }

    fn add(&self, process: HANDLE) -> io::Result<()> {
        check(unsafe { AssignProcessToJobObject(self.0, process) })
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        env, hint,
        os::windows::{io::AsRawHandle, process::CommandExt},
        process::{Child, Command, Stdio},
        thread,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{GetPriorityClass, OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    };

    /// Not a test itself: the processes that the real tests start and measure.
    #[test]
    #[ignore = "started by the other tests"]
    fn subject() {
        match env::var("SUBJECT").as_deref() {
            Ok("parent") => drop(subject_process("busy").wait()),
            Ok("busy") => {
                let until = Instant::now() + Duration::from_secs(15);
                let spin = move || {
                    while Instant::now() < until {
                        hint::spin_loop();
                    }
                };
                (0..2).for_each(|_| drop(thread::spawn(spin)));
                spin();
            }
            Ok("greedy") => {
                let bytes = total_memory() as usize / 100 * 3;
                thread::sleep(Duration::from_millis(300));
                std::process::exit(if Vec::<u8>::new().try_reserve_exact(bytes).is_ok() { 10 } else { 20 });
            }
            _ => {}
        }
    }

    fn subject_process(kind: &str) -> Child {
        Command::new(env::current_exe().unwrap())
            .args(["--ignored", "--exact", "job::tests::subject"])
            .env("SUBJECT", kind)
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .spawn()
            .unwrap()
    }

    fn query<T>(job: &Job, class: JOBOBJECTINFOCLASS) -> T {
        unsafe {
            let mut info: T = mem::zeroed();
            let size = mem::size_of::<T>() as u32;
            check(QueryInformationJobObject(job.0, class, &mut info as *mut T as *mut c_void, size, ptr::null_mut())).unwrap();
            info
        }
    }

    /// Percent of the whole PC's processor the job used over the next moment.
    fn usage(job: &Job) -> f64 {
        let used = || {
            let info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = query(job, JobObjectBasicAccountingInformation);
            Duration::from_nanos((info.TotalUserTime + info.TotalKernelTime) as u64 * 100)
        };
        thread::sleep(Duration::from_millis(300));
        let (before, start) = (used(), Instant::now());
        thread::sleep(Duration::from_millis(1800));
        let threads = thread::available_parallelism().unwrap().get() as f64;
        (used() - before).as_secs_f64() / start.elapsed().as_secs_f64() / threads * 100.0
    }

    #[test]
    fn limits_hold_for_the_whole_tree_and_change_live() {
        let limits = Limits { cpu: 5, memory: 50, total_cpu: 100, idle: false };
        // The load is all in a grandchild: three busy threads.
        let child = subject_process("parent");
        let job = Job::containing(child.as_raw_handle(), limits).unwrap();
        let priority = || unsafe { GetPriorityClass(child.as_raw_handle()) };

        let low = usage(&job);
        assert_eq!(priority(), BELOW_NORMAL_PRIORITY_CLASS);
        job.limit(Limits { cpu: 15, ..limits }).unwrap();
        let raised = usage(&job);
        job.limit(Limits { cpu: 5, total_cpu: 50, ..limits }).unwrap();
        let scaled = usage(&job);
        job.limit(Limits { cpu: 90, total_cpu: 5, idle: true, ..limits }).unwrap();
        let shared = usage(&job);
        assert_eq!(priority(), IDLE_PRIORITY_CLASS);
        println!("5% cap: {low:.1}%, raised to 15%: {raised:.1}%, 5% inside a 50% total: {scaled:.1}%, 90% inside a 5% total: {shared:.1}%");
        assert!(low < 7.0 && scaled < 7.0 && shared < 7.0, "over the cap");
        assert!(raised < 19.0 && raised > low * 1.5, "raising the cap did nothing");

        let list: [usize; 32] = query(&job, JobObjectBasicProcessIdList);
        let ids = &list[1..1 + (list[0] >> 32)];
        assert!(ids.len() >= 2, "the grandchild is not in the job");
        let handles: Vec<HANDLE> = ids.iter().map(|id| unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, *id as u32) }).collect();
        drop(job);
        for handle in handles {
            assert_eq!(unsafe { WaitForSingleObject(handle, 3000) }, WAIT_OBJECT_0, "a process outlived its job");
            unsafe { CloseHandle(handle) };
        }

        for (memory, expected) in [(1, 20), (50, 10)] {
            let mut child = subject_process("greedy");
            let _job = Job::containing(child.as_raw_handle(), Limits { memory, ..limits }).unwrap();
            assert_eq!(child.wait().unwrap().code(), Some(expected), "limit of {memory}%");
        }
    }
}
