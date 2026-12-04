#!/bin/sh
# agent-threads: this computer's cache of the pasted images of a session on another machine.
# The machine's session server sends each image in pages of base64 (server/image.js); the panel
# hands a page on here, and the finished file is drawn like one image.sh decoded, from the same
# cache root (the mod's data folder), trimmed to the same size.
# Usage:
#   imagecache.sh have <cache root> <folder> <line uuid> <count>
#     prints {"i":N,"file":"<name>","w":W,"h":H} for each of the prompt's images already here.
#   imagecache.sh part <cache root> <folder> <name> <token> <at> <of> <base64>...
#     adds the bytes at offset <at> of an image of <of> bytes (each argument whole base64).
#     Prints {"at":N}, the bytes it has now, or once it has them all and they start like the
#     kind its name says, the image's line as above. <token> keeps two panes' loads apart: a
#     pane uses one token, so a load it tries again writes over the part its last try left.
# Exit 2: a bad argument. 5: the page does not follow what is here (the load may be tried
# again). 6: all the bytes are here and are not the image the name says (it never will be).
set -eu
# The cache's folders and files are the reader's own, whatever the umask Herdr was started with.
umask 077
mode=$1
root=$2
sub=$3
max_kb=${HERDR_THREADS_IMAGE_KB:-204800}
case $sub in "" | *[!0-9A-Za-z_-]*) echo "bad folder" >&2; exit 2 ;; esac
dir="$root/$sub"

dims() {
  if command -v sips > /dev/null 2>&1; then
    sips -g pixelWidth -g pixelHeight "$1" 2> /dev/null | awk '/pixelWidth/ {w=$2} /pixelHeight/ {h=$2} END {printf "%d %d", w+0, h+0}'
  elif [ "$(head -c 8 "$1" | od -An -tx1 | tr -d ' \n')" = "89504e470d0a1a0a" ]; then
    od -An -tu1 -j16 -N8 "$1" | awk '{printf "%d %d", $1*16777216+$2*65536+$3*256+$4, $5*16777216+$6*65536+$7*256+$8}'
  else
    printf '0 0'
  fi
}
# The image type a file's first bytes say, as an extension, or nothing.
magic() {
  head -c 12 "$1" 2> /dev/null | od -An -tx1 | tr -d ' \n' | awk '
    /^89504e470d0a1a0a/ { print "png"; exit } /^ffd8ff/ { print "jpg"; exit }
    /^47494638/ { print "gif"; exit } /^52494646........57454250/ { print "webp"; exit }'
}
show() {
  wh=$(dims "$dir/$1")
  w=${wh%% *} h=${wh##* }
  printf '{"i":%s,"file":"%s","w":%s,"h":%s}\n' "$2" "$1" "${w:-0}" "${h:-0}"
}

case $mode in
  have)
    uuid=$4
    count=$5
    case $uuid in "" | *[!0-9A-Za-z_-]*) echo "bad uuid" >&2; exit 2 ;; esac
    case $count in "" | *[!0-9]*) echo "bad count" >&2; exit 2 ;; esac
    i=0
    while [ "$i" -lt "$count" ] && [ "$i" -lt 100 ]; do
      for e in png jpg gif webp; do
        if [ -s "$dir/$uuid-$i.$e" ]; then
          touch "$dir/$uuid-$i.$e"
          show "$uuid-$i.$e" "$i"
          break
        fi
      done
      i=$((i + 1))
    done ;;
  part)
    name=$4
    token=$5
    at=$6
    of=$7
    shift 7
    case $name in "" | .* | *[!0-9A-Za-z_.-]*) echo "bad name" >&2; exit 2 ;; esac
    case $name in *-*.png | *-*.jpg | *-*.gif | *-*.webp) ;; *) echo "bad name" >&2; exit 2 ;; esac
    case ${name%.*} in *.*) echo "bad name" >&2; exit 2 ;; esac
    case $token in "" | *[!0-9a-z]*) echo "bad token" >&2; exit 2 ;; esac
    case $at in "" | *[!0-9]*) echo "bad offset" >&2; exit 2 ;; esac
    case $of in "" | 0 | *[!0-9]*) echo "bad size" >&2; exit 2 ;; esac
    [ "$of" -le 52428800 ] || { echo "too large" >&2; exit 2; }
    mkdir -p "$dir"
    part="$dir/.$name.$token.part"
    if [ "$at" -eq 0 ]; then
      # Parts no load wrote to for an hour go first, in every session's folder.
      find "$root" -type f -name '.*.part' -mmin +60 -exec rm -f {} + 2> /dev/null || :
      : > "$part"
    fi
    [ -f "$part" ] && [ "$(($(wc -c < "$part")))" -eq "$at" ] || { echo "the page does not follow" >&2; exit 5; }
    for b in "$@"; do
      printf %s "$b" | base64 --decode >> "$part" 2> /dev/null || { rm -f "$part"; echo "not base64" >&2; exit 5; }
    done
    size=$(($(wc -c < "$part")))
    [ "$size" -le "$of" ] || { rm -f "$part"; echo "past the end" >&2; exit 5; }
    if [ "$size" -lt "$of" ]; then
      printf '{"at":%s}\n' "$size"
      exit 0
    fi
    [ "$(magic "$part")" = "${name##*.}" ] || { rm -f "$part"; echo "not an image" >&2; exit 6; }
    mv -f "$part" "$dir/$name"
    i=${name%.*}
    show "$name" "${i##*-}"
    # Keep the cache under max_kb: drop the least recently used files, a few at a time. A part
    # (its name starts with a dot) is a load still under way, and is left.
    n=0
    while [ "$n" -lt 50 ] && [ "$(du -sk "$root" | cut -f1)" -gt "$max_kb" ]; do
      old=$(find "$root" -type f -name '*-*.*' ! -name '.*' ! -name "$name" -exec ls -tr {} + 2> /dev/null | head -n 20)
      [ -n "$old" ] || break
      echo "$old" | while IFS= read -r f; do rm -f "$f"; done
      n=$((n + 1))
    done ;;
  *) echo "usage: imagecache.sh have|part ..." >&2; exit 2 ;;
esac
