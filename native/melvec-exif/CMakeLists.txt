cmake_minimum_required(VERSION 3.16)

project(melvec-exif)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(
    melvec-exif
    src/main.cpp
    src/jpeg_exif.cpp
    src/png_exif.cpp
    src/tiff_exif.cpp
)

if(CMAKE_SYSTEM_PROCESSOR MATCHES "^(arm64|aarch64)$")
    set(MELVEC_EXIF_ARCH_DIR "arm64")
elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|AMD64)$")
    set(MELVEC_EXIF_ARCH_DIR "x64")
else()
    set(MELVEC_EXIF_ARCH_DIR "${CMAKE_SYSTEM_PROCESSOR}")
endif()

set_target_properties(
    melvec-exif
    PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_SOURCE_DIR}/../../bin/mac/${MELVEC_EXIF_ARCH_DIR}"
)

target_include_directories(
    melvec-exif
    PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)
