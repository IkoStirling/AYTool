cmake_minimum_required(VERSION 3.20)

set(TOOL_NAME index_tool)

add_executable(${TOOL_NAME}
    src/main.cpp
)

target_include_directories(${TOOL_NAME} PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
)

target_link_libraries(${TOOL_NAME} PRIVATE
    AYStorage
    AYIO
)

if(MSVC)
    target_compile_options(${TOOL_NAME} PRIVATE /utf-8)
endif()

if(BUILD_TESTING)
    find_package(Python3 QUIET COMPONENTS Interpreter)
    if(Python3_Interpreter_FOUND)
        if(WIN32)
            find_package(unofficial-sqlite3 CONFIG REQUIRED)
            set(index_runtime_dir "$<TARGET_FILE_DIR:unofficial::sqlite3::sqlite3>")
        endif()
        add_test(NAME index_tool_paths COMMAND "${Python3_EXECUTABLE}"
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_paths.py" "$<TARGET_FILE:index_tool>" "${index_runtime_dir}")
    endif()
endif()
