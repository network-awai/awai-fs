// For disk_test.py: notes every write and sync of the file IMG, with its bytes, at the end of the file LOG_TO.
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static int ours(int fd){char p[PATH_MAX];const char*i=getenv("IMG");return fd>2&&i&&fcntl(fd,F_GETPATH,p)==0&&!strcmp(p,i);}
static void out(int64_t op,int64_t at,const void*b,int64_t n){int64_t h[3]={op,at,n};int f=open(getenv("LOG_TO"),O_WRONLY|O_APPEND|O_CREAT,0600);write(f,h,24);if(n)write(f,b,n);close(f);}
static ssize_t mw(int fd,const void*b,size_t n){int o=ours(fd);off_t at=o?lseek(fd,0,SEEK_CUR):0;ssize_t k=write(fd,b,n);if(o&&k>0)out(1,at,b,k);return k;}
static ssize_t mp(int fd,const void*b,size_t n,off_t at){ssize_t k=pwrite(fd,b,n,at);if(k>0&&ours(fd))out(1,at,b,k);return k;}
static int mf(int fd,int c,...){va_list v;va_start(v,c);long x=c==F_FULLFSYNC?0:va_arg(v,long);va_end(v);int k=fcntl(fd,c,x);if(c==F_FULLFSYNC&&!k&&ours(fd))out(2,0,0,0);return k;}
#define I(x,y) __attribute__((used,section("__DATA,__interpose"))) static struct{const void*a,*b;}i##x={x,y};
I(mw,write)I(mp,pwrite)I(mf,fcntl)
